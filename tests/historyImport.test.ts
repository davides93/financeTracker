import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyImportBatch,
  applySavedColumnMapping,
  classifyCsvMovementKind,
  detectDateFormat,
  detectDelimiter,
  detectHeaderRow,
  detectNumberFormat,
  indicesToColumnMapping,
  isTransferCsvRow,
  parseCsvRows,
  parseFormattedDate,
  parseFormattedMoney,
  prepareHistoryWithOptions,
  rollbackImportBatch,
} from '../src/historyImport.ts'
import type { Ledger, SavedImportProfile } from '../src/ledgerVault.ts'

test('imports bank CSV with 5 preamble lines, custom headers, semicolon delimiter, and 1.234,56 amounts', async () => {
  const csv = [
    'Estratto Conto Bancario',
    'Intestatario: Profilo Demo',
    'Conto: DEMO-0001',
    'Periodo: Gennaio 2026',
    'Valuta conto: EUR',
    'Data Operazione;Causale Movimento;Importo Contabile',
    '05/01/2026;Stipendio Azienda;2.450,75',
    '10/01/2026;Affitto Casa;-1.150,00',
    '15/01/2026;Spesa Supermercato;-84,30',
  ].join('\n')

  const delimiter = detectDelimiter(csv)
  assert.equal(delimiter, ';')

  const rows = parseCsvRows(csv, delimiter)
  const headerRow = detectHeaderRow(rows)
  assert.equal(headerRow, 5)
  assert.equal(rows[headerRow].lineNumber, 6)

  const result = await prepareHistoryWithOptions(csv, 'acc-1', [], {
    delimiter,
    headerRow,
    dateFormat: 'DD/MM/YYYY',
    numberFormat: '1.234,56',
    defaultCurrency: 'EUR',
    columns: { date: 0, label: 1, amount: 2 },
  })

  assert.equal(result.errors.length, 0)
  assert.equal(result.movements.length, 3)
  assert.equal(result.movements[0].date, '2026-01-05')
  assert.equal(result.movements[0].cents, 245075)
  assert.equal(result.movements[0].kind, 'income')
  assert.equal(result.movements[1].cents, -115000)
  assert.equal(result.movements[1].kind, 'expense')
  assert.equal(result.movements[2].cents, -8430)
  assert.equal(result.netCents, 245075 - 115000 - 8430)
  assert.deepEqual(result.dateRange, { from: '2026-01-05', to: '2026-01-15' })
})

test('collects 2 malformed rows and 3 non-EUR rows with exact row numbers and column names while importing valid EUR rows', async () => {
  const csv = [
    'Data,Descrizione,Importo,Valuta',
    '2026-01-01,Stipendio,2000.00,EUR',
    '2026-01-02,Hotel New York,-350.00,USD',
    '2026-02-31,Data impossibile,-15.00,EUR',
    '2026-01-04,Cena Londra,-45.50,GBP',
    '2026-01-05,Spesa Locale,-62.40,EUR',
    '2026-01-06,Importo rotto,abc,EUR',
    '2026-01-07,Treno Zurigo,-90.00,CHF',
    '2026-01-08,Bolletta Luce,-110.25,EUR',
  ].join('\n')

  const result = await prepareHistoryWithOptions(csv, 'acc-multi', [], {
    delimiter: ',',
    headerRow: 0,
    dateFormat: 'YYYY-MM-DD',
    numberFormat: '1,234.56',
  })

  assert.equal(result.movements.length, 3)
  assert.equal(result.errors.length, 5)
  assert.equal(result.nonEurCount, 3)
  assert.equal(result.malformedCount, 2)

  // Verify exact 1-based row numbers and failing column names
  assert.deepEqual(
    result.errors.map(e => ({ row: e.rowNumber, col: e.column, kind: e.kind })),
    [
      { row: 3, col: 'Valuta', kind: 'non_eur' },
      { row: 4, col: 'Data', kind: 'malformed' },
      { row: 5, col: 'Valuta', kind: 'non_eur' },
      { row: 7, col: 'Importo', kind: 'malformed' },
      { row: 8, col: 'Valuta', kind: 'non_eur' },
    ],
  )
})

test('supports Debit/Credit columns, Fee deduction, MM/DD/YYYY, and US thousands format', async () => {
  const csv = [
    'Date\tMemo\tDebit\tCredit\tFee',
    '01/25/2026\tWire Transfer\t\t1,500.50\t2.50',
    '01/28/2026\tLaptop Purchase\t1,200.00\t\t0.00',
  ].join('\n')

  assert.equal(detectDelimiter(csv), '\t')
  const result = await prepareHistoryWithOptions(csv, 'acc-us', [], {
    delimiter: '\t',
    headerRow: 0,
    dateFormat: 'MM/DD/YYYY',
    numberFormat: '1,234.56',
    defaultCurrency: 'EUR',
  })

  assert.equal(result.errors.length, 0)
  assert.equal(result.movements.length, 2)
  assert.equal(result.movements[0].date, '2026-01-25')
  assert.equal(result.movements[0].cents, 149800)
  assert.equal(result.movements[1].date, '2026-01-28')
  assert.equal(result.movements[1].cents, -120000)
})

test('preserves duplicate detection SHA-256 hash when re-importing the same CSV', async () => {
  const csv = [
    'Data,Descrizione,Importo,Valuta',
    '2026-03-01,Caffe,-2.50,EUR',
    '2026-03-01,Caffe,-2.50,EUR',
  ].join('\n')

  const first = await prepareHistoryWithOptions(csv, 'acc-dup', [])
  assert.equal(first.movements.length, 2)
  assert.equal(first.duplicates, 0)
  assert.ok(first.movements[0].id.startsWith('csv-'))
  assert.notEqual(first.movements[0].id, first.movements[1].id)

  const second = await prepareHistoryWithOptions(csv, 'acc-dup', first.movements)
  assert.equal(second.movements.length, 0)
  assert.equal(second.duplicates, 2)
})

test('saved column mapping pre-populates repeat imports and batch rollback restores balance', async () => {
  const headers = ['Giorno', 'Motivo', 'Totale EUR', 'Divisa']
  const savedProfile: SavedImportProfile = {
    delimiter: ';',
    headerRow: 2,
    dateFormat: 'DD/MM/YYYY',
    numberFormat: '1.234,56',
    defaultCurrency: 'EUR',
    skipInvalidRows: true,
    columns: indicesToColumnMapping(headers, {
      date: 0, label: 1, amount: 2, debit: -1, credit: -1,
      currency: 3, fee: -1, state: -1, type: -1, externalId: -1,
    }),
  }

  const reorderedHeaders = ['Divisa', 'Totale EUR', 'Giorno', 'Motivo']
  const mapped = applySavedColumnMapping(reorderedHeaders, savedProfile.columns)
  assert.equal(mapped.date, 2)
  assert.equal(mapped.label, 3)
  assert.equal(mapped.amount, 1)
  assert.equal(mapped.currency, 0)

  const initialLedger: Ledger = {
    accounts: [{ id: 'acc-1', name: 'Conto Principale', provider: 'ING', opening: 100000 }],
    movements: [{ id: 'manual-1', account: 'acc-1', date: '2026-01-01', label: 'Manuale', cents: -5000, kind: 'expense' }],
    spaces: [],
  }

  const importedMovements = [
    { id: 'csv-1', account: 'acc-1', date: '2026-01-05', label: 'Stipendio', cents: 200000, kind: 'income' as const },
    { id: 'csv-2', account: 'acc-1', date: '2026-01-06', label: 'Affitto', cents: -80000, kind: 'expense' as const },
  ]

  const afterImport = applyImportBatch(initialLedger, {
    account: 'acc-1',
    fileName: 'gennaio.csv',
    movements: importedMovements,
    profile: savedProfile,
    batchId: 'batch-1',
    importedAt: '2026-01-10T12:00:00.000Z',
  })

  assert.equal(afterImport.movements.length, 3)
  assert.equal(afterImport.importBatches?.length, 1)
  assert.equal(afterImport.importBatches?.[0].rowCount, 2)
  assert.equal(afterImport.importBatches?.[0].netCents, 120000)
  assert.deepEqual(afterImport.importMappings?.['acc-1'], savedProfile)

  const balanceAfterImport = afterImport.accounts[0].opening +
    afterImport.movements.reduce((s, m) => s + m.cents, 0)
  assert.equal(balanceAfterImport, 215000)

  const afterRollback = rollbackImportBatch(afterImport, 'batch-1')
  assert.equal(afterRollback.movements.length, 1)
  assert.equal(afterRollback.movements[0].id, 'manual-1')
  assert.equal(afterRollback.importBatches?.length, 0)

  const balanceAfterRollback = afterRollback.accounts[0].opening +
    afterRollback.movements.reduce((s, m) => s + m.cents, 0)
  assert.equal(balanceAfterRollback, 95000)
})

test('date and money parsers validate formats strictly', () => {
  assert.equal(parseFormattedDate('2026-01-31 12:30:00', 'YYYY-MM-DD'), '2026-01-31')
  assert.equal(parseFormattedDate('31/01/2026', 'DD/MM/YYYY'), '2026-01-31')
  assert.equal(parseFormattedDate('01/31/2026', 'MM/DD/YYYY'), '2026-01-31')
  assert.equal(parseFormattedDate('31/02/2026', 'DD/MM/YYYY'), null)

  assert.equal(parseFormattedMoney('1.234,56', '1.234,56'), 123456)
  assert.equal(parseFormattedMoney('-€ 1.234,56', '1.234,56'), -123456)
  assert.ok(Number.isNaN(parseFormattedMoney('1,234.56', '1.234,56')))

  assert.equal(parseFormattedMoney('1,234.56', '1,234.56'), 123456)
  assert.ok(Number.isNaN(parseFormattedMoney('1.234,56', '1,234.56')))

  assert.equal(detectDateFormat(['25/01/2026', '26/01/2026']), 'DD/MM/YYYY')
  assert.equal(detectDateFormat(['01/25/2026', '01/26/2026']), 'MM/DD/YYYY')
  assert.equal(detectNumberFormat(['1.234,56', '-45,20']), '1.234,56')
  assert.equal(detectNumberFormat(['1,234.56', '-45.20']), '1,234.56')
})

test('classifies Italian and English transfer rows by Tipo movimento or description while preserving duplicate hashes', async () => {
  assert.equal(isTransferCsvRow('TRANSFER', 'To Savings'), true)
  assert.equal(isTransferCsvRow('Giroconto', 'Conto Deposito'), true)
  assert.equal(isTransferCsvRow('TOPUP', 'Apple Pay'), true)
  assert.equal(isTransferCsvRow('TOP-UP', 'Card'), true)
  assert.equal(isTransferCsvRow('', 'Ricarica Revolut'), true)
  assert.equal(isTransferCsvRow('', 'Bonifico interno'), true)
  assert.equal(isTransferCsvRow('', 'Trasferimento fondi'), true)
  assert.equal(isTransferCsvRow('CARD_PAYMENT', 'Esselunga Milano'), false)

  assert.equal(classifyCsvMovementKind(-30000, 'TRANSFER', 'Revolut'), 'transfer')
  assert.equal(classifyCsvMovementKind(-8450, 'CARD_PAYMENT', 'Esselunga Milano'), 'expense')
  assert.equal(classifyCsvMovementKind(4500, 'REFUND', 'Rimborso treno'), 'income')

  const csv = [
    'Data,Descrizione,Tipo,Importo,Valuta',
    '2026-12-10,Rimborso treno,REFUND,45.00,EUR',
    '2026-12-11,Giroconto conto deposito,GIROCONTO,-200.00,EUR',
    '2026-12-13,Esselunga Milano,CARD_PAYMENT,-84.50,EUR',
    '2026-12-14,Ricarica Revolut,TOPUP,-300.00,EUR',
    '2026-12-15,Bonifico interno risparmi,BONIFICO,-150.00,EUR',
    '2026-12-16,To Brokerage,TRANSFER,-100.00,EUR',
  ].join('\n')

  const first = await prepareHistoryWithOptions(csv, 'acc-ing', [], {
    delimiter: ',',
    headerRow: 0,
    dateFormat: 'YYYY-MM-DD',
    numberFormat: '1,234.56',
  })

  assert.equal(first.errors.length, 0)
  assert.equal(first.movements.length, 6)
  assert.equal(first.transferCount, 4)
  assert.deepEqual(
    first.movements.map(m => ({ label: m.label, kind: m.kind })),
    [
      { label: 'Rimborso treno', kind: 'income' },
      { label: 'Giroconto conto deposito', kind: 'transfer' },
      { label: 'Esselunga Milano', kind: 'expense' },
      { label: 'Ricarica Revolut', kind: 'transfer' },
      { label: 'Bonifico interno risparmi', kind: 'transfer' },
      { label: 'To Brokerage', kind: 'transfer' },
    ],
  )

  // Re-importing the exact same CSV detects every row as duplicate (SHA-256 fingerprint unchanged)
  const second = await prepareHistoryWithOptions(csv, 'acc-ing', first.movements, {
    delimiter: ',',
    headerRow: 0,
    dateFormat: 'YYYY-MM-DD',
    numberFormat: '1,234.56',
  })
  assert.equal(second.movements.length, 0)
  assert.equal(second.duplicates, 6)
  assert.equal(second.transferCount, 0)
})
