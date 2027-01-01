import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatItalianDate, formatItalianDateTime } from '../src/formatDate.ts'

test('formatItalianDate formats valid ISO YYYY-MM-DD dates as DD/MM/YYYY', () => {
  assert.equal(formatItalianDate('2026-01-15'), '15/01/2026')
  assert.equal(formatItalianDate('2024-02-29'), '29/02/2024')
  assert.equal(formatItalianDate('2026-12-31'), '31/12/2026')
  assert.equal(formatItalianDate('  2026-03-07  '), '07/03/2026')
})

test('formatItalianDate extracts DD/MM/YYYY from valid ISO timestamps', () => {
  assert.equal(formatItalianDate('2025-03-14T10:00:00Z'), '14/03/2025')
  assert.equal(formatItalianDate('2026-07-01T00:00:00.000Z'), '01/07/2026')
  assert.equal(formatItalianDate('2026-07-01 09:45:12'), '01/07/2026')
  // East or west of Greenwich, a timestamp without a time zone keeps the day that is written.
  assert.equal(formatItalianDate('2026-07-01 00:10:00'), '01/07/2026')
  assert.equal(formatItalianDate('2026-07-01T23:50'), '01/07/2026')
})

test('formatItalianDateTime formats valid ISO timestamps as DD/MM/YYYY, HH:mm', () => {
  const iso = '2026-01-15T14:30:00Z'
  const expected = new Intl.DateTimeFormat('it-IT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso))

  assert.equal(formatItalianDateTime(iso), expected)
  assert.match(formatItalianDateTime(iso), /^\d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}$/)
  assert.equal(formatItalianDateTime('2026-01-15'), '15/01/2026')
})

test('formatItalianDate and formatItalianDateTime safely fall back to trimmed input on invalid strings', () => {
  const invalidInputs = [
    '',
    '   ',
    '2026-02-29',
    '2026-02-30',
    '2026-13-01',
    '2026-00-10',
    '2026-04-31T10:00:00Z',
    '15/01/2026',
    'not-a-date',
    '  invalid value  ',
  ]

  for (const input of invalidInputs) {
    assert.equal(
      formatItalianDate(input),
      input.trim(),
      `formatItalianDate fallback for ${JSON.stringify(input)}`,
    )
    assert.equal(
      formatItalianDateTime(input),
      input.trim(),
      `formatItalianDateTime fallback for ${JSON.stringify(input)}`,
    )
  }
})
