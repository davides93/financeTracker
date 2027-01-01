import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  escapeCsvField,
  exportAccountsCsv,
  exportMovementsCsv,
  exportReadableJson,
  formatCsvAmount,
  sanitizeCsvText,
} from '../src/ledgerExport.ts'
import type { Ledger } from '../src/ledgerVault.ts'

const sampleLedger: Ledger = {
  accounts: [
    { id: 'acc-1', name: 'Conto "Principale", Casa', provider: 'ING', opening: 100050 },
    { id: 'acc-2', name: '=HYPERLINK("https://example.com")', provider: '+Revolut', opening: 0 },
  ],
  movements: [
    {
      id: 'mov-1',
      account: 'acc-1',
      date: '2026-11-01',
      label: 'Spesa, mercato\nsettimanale',
      cents: -4525,
      kind: 'expense',
    },
    {
      id: 'mov-2',
      account: 'acc-1',
      date: '2026-11-05',
      label: '=SUM(A1:A2)',
      cents: 120000,
      kind: 'income',
    },
    {
      id: 'mov-3',
      account: 'acc-2',
      date: '2026-11-03',
      label: '@cmd|calc',
      cents: -1000,
      kind: 'expense',
    },
    {
      id: 'mov-4',
      account: 'acc-2',
      date: '2026-11-02',
      label: '-2+3',
      cents: -500,
      kind: 'expense',
    },
  ],
  spaces: [
    {
      id: 'sp-1',
      name: 'Vacanza',
      member: 'Sam',
      expenses: [{ id: 'ex-1', label: 'Hotel', cents: 15000, payer: 'me' }],
    },
  ],
}

test('neutralizes spreadsheet formula prefixes and escapes RFC 4180 special characters', () => {
  for (const input of ['=1+1', '+cmd', '-1+2', '@SUM(A1)', '\t=1+1', '\r+1', '  =EVIL()']) {
    assert.ok(
      sanitizeCsvText(input).startsWith("'"),
      `Expected formula prefix neutralization for ${JSON.stringify(input)}`,
    )
  }
  assert.equal(sanitizeCsvText('Spesa normale'), 'Spesa normale')
  assert.equal(escapeCsvField('a,b'), '"a,b"')
  assert.equal(escapeCsvField('a "quoted" b'), '"a ""quoted"" b"')
  assert.equal(escapeCsvField('line1\nline2'), '"line1\nline2"')
  assert.equal(formatCsvAmount(-4525), '-45.25')
  assert.equal(formatCsvAmount(100050), '1000.50')
})

test('exports accounts CSV with computed balances, quoting, and formula neutralization', () => {
  const csv = exportAccountsCsv(sampleLedger)
  const lines = csv.trimEnd().split('\r\n')
  assert.equal(lines.length, 3)
  assert.equal(lines[0], 'id,nome,istituto,saldo_iniziale,saldo_attuale,valuta')
  assert.equal(lines[1], 'acc-1,"Conto ""Principale"", Casa",ING,1000.50,2155.25,EUR')
  assert.equal(lines[2], `acc-2,"'=HYPERLINK(""https://example.com"")",'+Revolut,0.00,-15.00,EUR`)
})

test('exports movements CSV sorted by date descending with formula neutralization and consistent formatting', () => {
  const csv = exportMovementsCsv(sampleLedger)
  assert.ok(csv.startsWith('data,conto,istituto,tipo,descrizione,importo,valuta\r\n'))
  assert.ok(
    csv.includes(
      '2026-11-05,"Conto ""Principale"", Casa",ING,income,\'=SUM(A1:A2),1200.00,EUR\r\n',
    ),
  )
  assert.ok(
    csv.includes(
      '2026-11-03,"\'=HYPERLINK(""https://example.com"")",\'+Revolut,expense,\'@cmd|calc,-10.00,EUR\r\n',
    ),
  )
  assert.ok(
    csv.includes(
      '2026-11-02,"\'=HYPERLINK(""https://example.com"")",\'+Revolut,expense,\'-2+3,-5.00,EUR\r\n',
    ),
  )
  assert.ok(
    csv.includes(
      '2026-11-01,"Conto ""Principale"", Casa",ING,expense,"Spesa, mercato\nsettimanale",-45.25,EUR\r\n',
    ),
  )
})

test('exports each amount with the currency of its account', () => {
  const ledger: Ledger = {
    accounts: [{ id: 'usd', name: 'Dollari', provider: 'Revolut', opening: 1000, currency: 'USD' }],
    movements: [
      { id: 'm', account: 'usd', date: '2026-11-01', label: 'Libro', cents: -250, kind: 'expense' },
    ],
    spaces: [],
  }
  assert.ok(exportAccountsCsv(ledger).includes('usd,Dollari,Revolut,10.00,7.50,USD\r\n'))
  assert.ok(
    exportMovementsCsv(ledger).includes('2026-11-01,Dollari,Revolut,expense,Libro,-2.50,USD\r\n'),
  )
})

test('exports readable JSON containing full decrypted ledger and metadata', () => {
  const json = exportReadableJson(sampleLedger, '2026-11-06T10:00:00.000Z')
  const parsed = JSON.parse(json) as { format: string; exportedAt: string; ledger: Ledger }
  assert.equal(parsed.format, 'orizzonte-ledger-plain-v1')
  assert.equal(parsed.exportedAt, '2026-11-06T10:00:00.000Z')
  assert.deepEqual(parsed.ledger, sampleLedger)
})

test('neutralizes formulas that a semicolon or a line break would move to a new cell', () => {
  assert.equal(sanitizeCsvText('Bolletta;=1+1'), "Bolletta;'=1+1")
  assert.equal(sanitizeCsvText('Bolletta; @SUM(A1)'), "Bolletta; '@SUM(A1)")
  assert.equal(sanitizeCsvText('Bolletta\n-1+2'), "Bolletta\n'-1+2")
  assert.equal(sanitizeCsvText('Luce; gas - casa'), 'Luce; gas - casa')
  assert.equal(escapeCsvField('a;b'), '"a;b"')
})
