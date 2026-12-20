import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { RevolutSnapshot } from '../src/RevolutInvestments.tsx'
import { parsePositiveNumber, parseQuotes, valueRevolut, applyValuation, validateHttpsSource, validateQuote, type QuoteFile } from '../src/revolutPricing.ts'
const snapshot = { first_transaction: '2026-11-01', last_transaction: '2026-11-05', transaction_count: 1, realized_pnl_lots: 0, positions: [{ broker_ticker: 'DEMO', quantity: '2.5', currency: 'EUR', open: true }], cash: { EUR: '100' }, warnings: [], movements: [] }
const quotes = { as_of: '2026-11-06', quotes: [{ broker_ticker: 'DEMO', isin: 'IE0000000000', ticker: 'DEMO', market: 'XETR', currency: 'EUR', price: 40, source: 'https://example.com/synthetic' }] }
const report = { config: { accounts: { revolut: { initial_eur: 50, as_of: '2026-11-01', weekly_eur: 50 }, directa: { initial_eur: 10000, as_of: '2026-11-01', monthly_eur: 200 } } }, results: { invariato: { rates: { revolut: 0, directa: 0 }, path: [], final: { total_eur: 0, date: '', capital_without_returns_eur: 0 } } }, audit: { snapshot_cash_difference_eur: null } }
test('fractional positions, cash and five-year PAC; preserve source report', () => {
  const value = valueRevolut(snapshot, parseQuotes(JSON.stringify(quotes), '2026-11-06'), '2026-11-06')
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
  for (const q of [ { ...quotes, as_of: '2026-11-07' }, { ...quotes, quotes: [...quotes.quotes, ...quotes.quotes] },
    ...[0, -2, null].map(price => ({ ...quotes, quotes: [{ ...quotes.quotes[0], price }] })),
    { ...quotes, quotes: [{ ...quotes.quotes[0], source: 'javascript:alert(1)' }] },
  ]) assert.throws(() => parseQuotes(JSON.stringify(q), '2026-11-06'))
})
test('growth uses ACT/365.25 and rejects missing rates', () => {
  const value = valueRevolut(snapshot, quotes, '2026-11-06')
  const single = { ...report, config: { accounts: { revolut: { initial_eur: 0, as_of: '2026-11-01' } } }, results: { growth: { ...report.results.invariato, rates: { revolut: 0.1 } } } }
  const result = applyValuation(single, value).results.growth
  const years = (Date.parse('2031-11-06') - Date.parse('2026-11-06')) / 86400000 / 365.25
  assert.ok(Math.abs(result.final.total_eur - 200 * 1.1 ** years) < 1e-8)
  assert.throws(() => applyValuation({ ...single, results: { growth: { ...single.results.growth, rates: {} } } }, value))
})
test('matches the Python engine with growth and end-of-month contributions', async () => {
  const { execFileSync } = await import('node:child_process')
  const value = { ...valueRevolut(snapshot, quotes, '2026-11-06'), as_of: '2028-01-31' }
  const base = { ...report, results: { esempio: { ...report.results.invariato, rates: { directa: 0.04, revolut: -0.02 } } } }
  const result = applyValuation(base, value)
  const config = { start_date: value.as_of, years: 5, accounts: result.config.accounts }
  const python = JSON.parse(execFileSync('python3', ['-c', 'import json,sys; from forecasting.scenarios import project; x=json.load(sys.stdin); print(json.dumps(project(x["config"],x["rates"])))'], { input: JSON.stringify({ config, rates: base.results.esempio.rates }), encoding: 'utf8' }))
  assert.equal(result.results.esempio.path.length, python.path.length)
  result.results.esempio.path.forEach((point, i) => {
    assert.equal(point.date, python.path[i].date)
    assert.ok(Math.abs(point.total_eur - python.path[i].total_eur) < 1e-7)
    assert.equal(point.capital_without_returns_eur, python.path[i].capital_without_returns_eur)
  })
})
test('parses multi-currency quotes and fx_rates while rejecting invalid currencies or rates', () => {
  const usdQuotes = {
    as_of: '2026-11-06',
    fx_rates: { USD: 0.92, GBP: 1.18 },
    quotes: [
      { broker_ticker: 'USDM', isin: 'US0000000000', ticker: 'USDM', market: 'XNAS', currency: 'USD', price: 100, source: 'https://example.com/usd' },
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
  const multiQuotes = parseQuotes(JSON.stringify({
    as_of: '2026-11-06',
    fx_rates: { USD: 0.9 },
    quotes: [
      ...quotes.quotes,
      { broker_ticker: 'USDM', isin: 'US0000000000', ticker: 'USDM', market: 'XNAS', currency: 'USD', price: 25, source: 'https://example.com/usdm' },
    ],
  }), '2026-11-06')

  const value = valueRevolut(multiSnapshot, multiQuotes, '2026-11-06')
  assert.deepEqual(value.blockers, [])
  assert.deepEqual(value.missing_fx, [])
  assert.equal(value.cash_eur, 145)
  assert.equal(value.total_eur, 335)
  const usdRow = value.rows.find(r => r.broker_ticker === 'USDM')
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
    quotes: [{ broker_ticker: 'USDM', isin: 'US0000000000', ticker: 'USDM', market: 'XNAS', currency: 'USD', price: 50, source: 'https://example.com/usdm' }],
  }
  const posVal = valueRevolut(usdPosSnapshot, usdOnlyQuote, '2026-11-06')
  assert.deepEqual(posVal.missing_fx, ['USD'])
  assert.ok(posVal.blockers.some(b => b.includes('USD/EUR')))
  assert.equal(posVal.rows[0].value_native, 100)
  assert.equal(posVal.rows[0].value_eur, null)
  assert.throws(() => applyValuation(report, posVal, { stale_quotes: true, snapshot_warnings: true }))

  const gbpCashSnapshot: RevolutSnapshot = {
    ...snapshot,
    cash: { EUR: '100', GBP: '25' },
  }
  const cashVal = valueRevolut(gbpCashSnapshot, quotes, '2026-11-06')
  assert.deepEqual(cashVal.missing_fx, ['GBP'])
  assert.ok(cashVal.blockers.some(b => b.includes('GBP/EUR')))
  assert.throws(() => applyValuation(report, cashVal, { stale_quotes: true, snapshot_warnings: true }))
})

test('separates soft warnings from blockers and requires explicit acknowledgments in applyValuation', () => {
  const warnSnapshot: RevolutSnapshot = {
    ...snapshot,
    warnings: [{ kind: 'large_trade_price_change', ticker: 'DEMO', date: '2026-11-03', previous_price: '120', new_price: '30' }],
  }
  const bothSoft = valueRevolut(warnSnapshot, quotes, '2026-11-20')
  assert.deepEqual(bothSoft.blockers, [])
  assert.equal(bothSoft.stale_quotes, true)
  assert.equal(bothSoft.snapshot_warnings, true)

  assert.throws(() => applyValuation(report, bothSoft))
  assert.throws(() => applyValuation(report, bothSoft, { stale_quotes: true }))
  assert.throws(() => applyValuation(report, bothSoft, { snapshot_warnings: true }))

  const confirmed = applyValuation(report, bothSoft, { stale_quotes: true, snapshot_warnings: true })
  assert.equal(confirmed.config.accounts.revolut.initial_eur, 200)

  const predatesSnapshot: RevolutSnapshot = { ...warnSnapshot, last_transaction: '2026-11-07' }
  const hardBlocked = valueRevolut(predatesSnapshot, quotes, '2026-11-20')
  assert.ok(hardBlocked.blockers.length > 0)
  assert.throws(() => applyValuation(report, hardBlocked, { stale_quotes: true, snapshot_warnings: true }))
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

  assert.equal(validateQuote({
    broker_ticker: 'USDM',
    isin: 'US0000000000',
    ticker: 'USDM',
    market: 'XNAS',
    currency: 'USD',
    price: 12.5,
    source: 'https://example.com/usdm',
  }), null)
  assert.ok(validateQuote({
    broker_ticker: 'USDM',
    isin: 'US0000000000',
    ticker: 'USDM',
    market: 'XNAS',
    currency: 'USD',
    price: 0,
    source: 'https://example.com/usdm',
  }))
})

test('parseQuotes reports clean JSON syntax and field-specific errors with 1-based index and ticker', () => {
  const baseQuote = quotes.quotes[0]
  assert.throws(
    () => parseQuotes('{invalid json', '2026-11-06'),
    /sintassi JSON non corretta/,
  )
  assert.throws(
    () => parseQuotes(JSON.stringify({ as_of: '2026-11-06', quotes: [{ ...baseQuote, broker_ticker: '   ' }] }), '2026-11-06'),
    /Quotazione #1: ticker broker/,
  )
  assert.throws(
    () => parseQuotes(JSON.stringify({ as_of: '2026-11-06', quotes: [baseQuote, { ...baseQuote, broker_ticker: 'VWCE', isin: 'BAD' }] }), '2026-11-06'),
    /Quotazione #2 \(VWCE\): codice ISIN non valido/,
  )
  assert.throws(
    () => parseQuotes(JSON.stringify({ as_of: '2026-11-06', quotes: [baseQuote, { ...baseQuote, broker_ticker: 'VWCE', ticker: '' }] }), '2026-11-06'),
    /Quotazione #2 \(VWCE\): ticker mancante/,
  )
  assert.throws(
    () => parseQuotes(JSON.stringify({ as_of: '2026-11-06', quotes: [baseQuote, { ...baseQuote, broker_ticker: 'VWCE', market: 'MIL' }] }), '2026-11-06'),
    /Quotazione #2 \(VWCE\): codice di borsa non valido \(atteso codice a 4 caratteri, es\. XMIL\)/,
  )
  assert.throws(
    () => parseQuotes(JSON.stringify({ as_of: '2026-11-06', quotes: [baseQuote, { ...baseQuote, broker_ticker: 'VWCE', currency: 'US' }] }), '2026-11-06'),
    /Quotazione #2 \(VWCE\): valuta non valida/,
  )
  assert.throws(
    () => parseQuotes(JSON.stringify({ as_of: '2026-11-06', quotes: [baseQuote, { ...baseQuote, broker_ticker: 'VWCE', price: 0 }] }), '2026-11-06'),
    /Quotazione #2 \(VWCE\): prezzo non valido/,
  )
  assert.throws(
    () => parseQuotes(JSON.stringify({ as_of: '2026-11-06', quotes: [baseQuote, { ...baseQuote, broker_ticker: 'VWCE', source: 'http://example.com' }] }), '2026-11-06'),
    /Quotazione #2 \(VWCE\): fonte non valida \(indica un indirizzo HTTPS verificabile\)/,
  )
  assert.throws(
    () => parseQuotes(JSON.stringify({ as_of: '2026-11-06', quotes: [baseQuote, { ...baseQuote, broker_ticker: 'VWCE', source: 'https://user:pass@example.com/q' }] }), '2026-11-06'),
    /Quotazione #2 \(VWCE\): la fonte HTTPS non deve contenere credenziali/,
  )
  assert.throws(
    () => parseQuotes(JSON.stringify({ as_of: '2026-11-06', quotes: [baseQuote, { ...baseQuote }] }), '2026-11-06'),
    /Quotazione #2 \(DEMO\): quotazione duplicata per ticker DEMO e valuta EUR/,
  )
})

test('applyValuation explains corporate events in plain Italian when warnings exist', () => {
  const value = valueRevolut({ ...snapshot, warnings: [{ kind: 'split' }] }, quotes, '2026-11-06')
  assert.equal(value.snapshot_warnings, true)
  assert.ok(value.blockers.every(b => !/corporate action/i.test(b)))
  assert.throws(
    () => applyValuation(report, value),
    /eventi societari \(come frazionamenti o dividendi\)/i,
  )
})
