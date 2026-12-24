import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  accountCurrency,
  formatCents,
  formatCurrencyCents,
  formatEur,
  formatFxRate,
  formatIsoDateIt,
  formatPac,
  isValidIsoDate,
  normalizeCurrency,
  parseEurCents,
  parseFxRate,
} from '../src/formatters.ts'

const referenceEur = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' })

test('formatEur and formatCents match it-IT EUR formatting', () => {
  const eurCases = [0, -0, 1, 0.1, 19.995, 1234.56, -1234.56, 1_000_000]
  for (const amount of eurCases) {
    assert.equal(formatEur(amount), referenceEur.format(amount))
  }

  const centsCases = [
    [0, 0],
    [5, 0.05],
    [123456, 1234.56],
    [-123456, -1234.56],
  ] as const
  for (const [cents, eur] of centsCases) {
    assert.equal(formatCents(cents), referenceEur.format(eur))
    assert.equal(formatCents(cents), formatEur(eur))
  }
})

test('parseEurCents handles valid decimals, rounding, and -0 across 14 valid cases', () => {
  const validCases: readonly [string, number][] = [
    ['0', 0],
    ['-0', -0],
    ['-0.00', -0],
    ['-0,00', -0],
    ['0.01', 1],
    ['1', 100],
    ['1.15', 115],
    ['19.99', 1999],
    ['19,99', 1999],
    ['19.9', 1990],
    ['19,9', 1990],
    ['-42.50', -4250],
    ['999999999.99', 99_999_999_999],
    ['-999999999,99', -99_999_999_999],
  ]
  for (const [input, expected] of validCases) {
    const actual = parseEurCents(input)
    assert.ok(
      Object.is(actual, expected),
      `expected Object.is(parseEurCents(${JSON.stringify(input)}), ${expected}), got ${actual}`,
    )
  }
})

test('parseEurCents returns NaN for invalid currency strings across 10 invalid cases', () => {
  const invalidCases = [
    '',
    ' ',
    ' 10',
    '10 ',
    '10.123',
    '10,123',
    '1000000000',
    '1,2,3',
    '+10.00',
    'abc',
  ]
  for (const input of invalidCases) {
    assert.ok(Number.isNaN(parseEurCents(input)), `expected NaN for ${JSON.stringify(input)}`)
  }
})

test('isValidIsoDate validates calendar dates, leap years, rollovers, and non-strings across 20 cases', () => {
  const validDates = [
    '2026-01-01',
    '2024-02-29',
    '2000-02-29',
    '2026-04-30',
    '2026-12-31',
    '1970-01-01',
  ]
  for (const value of validDates) {
    assert.equal(isValidIsoDate(value), true, `expected valid date for ${value}`)
  }

  const invalidValues: unknown[] = [
    '2026-02-29',
    '1900-02-29',
    '2026-02-30',
    '2026-04-31',
    '2026-13-01',
    '2026-00-10',
    '2026-01-00',
    '',
    '2026-1-1',
    '01/01/2026',
    '2026-01-01T00:00:00Z',
    null,
    undefined,
    20260101,
  ]
  for (const value of invalidValues) {
    assert.equal(isValidIsoDate(value), false, `expected invalid date for ${String(value)}`)
  }
})

test('formatIsoDateIt converts ISO dates to Italian dd/mm/yyyy format', () => {
  const cases: readonly [string, string][] = [
    ['2026-12-10', '10/12/2026'],
    ['2024-02-29', '29/02/2024'],
    ['1970-01-01', '01/01/1970'],
  ]
  for (const [iso, expected] of cases) {
    assert.equal(formatIsoDateIt(iso), expected)
  }
})

test('formatPac handles unset, monthly-only, weekly-only, and dual-cadence plans', () => {
  assert.equal(formatPac({}), 'Nessun piano di accumulo attivo')
  assert.equal(formatPac({ monthly_eur: 0, weekly_eur: 0 }), 'Nessun piano di accumulo attivo')
  assert.equal(formatPac({ monthly_eur: 0 }), 'Nessun piano di accumulo attivo')
  assert.equal(formatPac({ weekly_eur: 0 }), 'Nessun piano di accumulo attivo')
  assert.equal(formatPac({ monthly_eur: -10, weekly_eur: -5 }), 'Nessun piano di accumulo attivo')

  assert.equal(formatPac({ monthly_eur: 200 }), `PAC: ${referenceEur.format(200)} al mese`)
  assert.equal(
    formatPac({ monthly_eur: 200, weekly_eur: 0 }),
    `PAC: ${referenceEur.format(200)} al mese`,
  )

  assert.equal(formatPac({ weekly_eur: 50 }), `PAC: ${referenceEur.format(50)} alla settimana`)
  assert.equal(
    formatPac({ monthly_eur: 0, weekly_eur: 50 }),
    `PAC: ${referenceEur.format(50)} alla settimana`,
  )

  assert.equal(
    formatPac({ monthly_eur: 200, weekly_eur: 50 }),
    `PAC: ${referenceEur.format(200)} al mese + ${referenceEur.format(50)} alla settimana`,
  )
})

test('formatCurrencyCents, normalizeCurrency, accountCurrency, and FX rate helpers handle multi-currency values', () => {
  const usdRef = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'USD' })
  const gbpRef = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'GBP' })
  const chfRef = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'CHF' })

  assert.equal(formatCents(185_000, 'USD'), usdRef.format(1850))
  assert.equal(formatCurrencyCents(185_000, 'usd'), usdRef.format(1850))
  assert.equal(formatCurrencyCents(-4_550, 'GBP'), gbpRef.format(-45.5))
  assert.equal(formatCurrencyCents(100_000, 'CHF'), chfRef.format(1000))

  assert.equal(normalizeCurrency(undefined), 'EUR')
  assert.equal(normalizeCurrency(''), 'EUR')
  assert.equal(normalizeCurrency(' usd '), 'USD')
  assert.equal(normalizeCurrency('invalid'), 'EUR')
  assert.equal(accountCurrency({}), 'EUR')
  assert.equal(accountCurrency({ currency: 'gbp' }), 'GBP')

  assert.equal(
    formatFxRate(0.92),
    new Intl.NumberFormat('it-IT', { minimumFractionDigits: 4, maximumFractionDigits: 4 }).format(
      0.92,
    ),
  )
  assert.equal(parseFxRate('0,9200'), 0.92)
  assert.equal(parseFxRate('1.165'), 1.165)
  assert.ok(Number.isNaN(parseFxRate('0')))
  assert.ok(Number.isNaN(parseFxRate('-0.5')))
  assert.ok(Number.isNaN(parseFxRate('abc')))
})
