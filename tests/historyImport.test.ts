import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  HASH_CHUNK_SIZE,
  applyImportBatch,
  applySavedColumnMapping,
  classifyCsvMovementKind,
  collectDateSamples,
  collectNumberSamples,
  DATE_SAMPLE_LIMIT,
  detectDateFormat,
  detectDelimiter,
  detectHeaderRow,
  detectNumberFormat,
  guessColumnIndices,
  indicesToColumnMapping,
  isTransferCsvRow,
  NUMBER_SAMPLE_LIMIT,
  parseCsvRows,
  parseFormattedDate,
  parseFormattedMoney,
  prepareHistoryWithOptions,
  rollbackImportBatch,
} from '../src/historyImport.ts'
import type { RawCsvRow } from '../src/historyImport.ts'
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
    result.errors.map((e) => ({ row: e.rowNumber, col: e.column, kind: e.kind })),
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
      date: 0,
      label: 1,
      amount: 2,
      debit: -1,
      credit: -1,
      currency: 3,
      fee: -1,
      state: -1,
      type: -1,
      externalId: -1,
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
    movements: [
      {
        id: 'manual-1',
        account: 'acc-1',
        date: '2026-01-01',
        label: 'Manuale',
        cents: -5000,
        kind: 'expense',
      },
    ],
    spaces: [],
  }

  const importedMovements = [
    {
      id: 'csv-1',
      account: 'acc-1',
      date: '2026-01-05',
      label: 'Stipendio',
      cents: 200000,
      kind: 'income' as const,
    },
    {
      id: 'csv-2',
      account: 'acc-1',
      date: '2026-01-06',
      label: 'Affitto',
      cents: -80000,
      kind: 'expense' as const,
    },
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

  const balanceAfterImport =
    afterImport.accounts[0].opening + afterImport.movements.reduce((s, m) => s + m.cents, 0)
  assert.equal(balanceAfterImport, 215000)

  const afterRollback = rollbackImportBatch(afterImport, 'batch-1')
  assert.equal(afterRollback.movements.length, 1)
  assert.equal(afterRollback.movements[0].id, 'manual-1')
  assert.equal(afterRollback.importBatches?.length, 0)

  const balanceAfterRollback =
    afterRollback.accounts[0].opening + afterRollback.movements.reduce((s, m) => s + m.cents, 0)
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

  assert.equal(classifyCsvMovementKind(-30000, 'TRANSFER', 'Revolut'), 'expense')
  assert.equal(classifyCsvMovementKind(-30000, 'TRANSFER', 'Revolut', true), 'transfer')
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
  // Only "giroconto" proves a transfer by itself; the other three are proposed.
  assert.equal(first.transferCount, 1)
  assert.equal(first.suggestedTransferIds.length, 3)
  assert.deepEqual(
    first.movements.map((m) => ({ label: m.label, kind: m.kind })),
    [
      { label: 'Rimborso treno', kind: 'income' },
      { label: 'Giroconto conto deposito', kind: 'transfer' },
      { label: 'Esselunga Milano', kind: 'expense' },
      { label: 'Ricarica Revolut', kind: 'expense' },
      { label: 'Bonifico interno risparmi', kind: 'expense' },
      { label: 'To Brokerage', kind: 'expense' },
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

test('detectDelimiter scans incrementally across BOM, CRLF, preamble, and stops after 30 non-empty lines', () => {
  assert.equal(detectDelimiter(''), ',')
  assert.equal(detectDelimiter('\uFEFF   \r\n\n  '), ',')
  assert.equal(
    detectDelimiter('\uFEFFEstratto\r\n\r\nData;Descrizione;Importo\r\n01/01/2026;Test;10,00\r\n'),
    ';',
  )
  assert.equal(detectDelimiter('Date\tDescription\tAmount\r\n2026-01-01\tCoffee\t-3.50'), '\t')
  assert.equal(
    detectDelimiter('Date,Description,Amount\n2026-01-01,"Note;with;semicolons",-3.50'),
    ',',
  )

  // First 30 non-empty lines use ';', followed by 200 lines using ',' — must inspect only the first 30.
  const lines: string[] = ['', '   ']
  for (let i = 0; i < 30; i++) lines.push(`01/01/2026;Voce ${i};10,00`)
  for (let i = 0; i < 200; i++) lines.push(`2026-01-01,Item ${i},10.00,EUR,extra`)
  assert.equal(detectDelimiter(lines.join('\r\n')), ';')
})

test('collectDateSamples and collectNumberSamples cap samples and stop scanning immediately once full', () => {
  const baseRows: RawCsvRow[] = Array.from({ length: 200 }, (_, i) => ({
    lineNumber: i + 1,
    cells: [
      i % 2 === 0 ? `2026-01-${String((i % 28) + 1).padStart(2, '0')}` : '',
      `Row ${i}`,
      i % 3 === 0 ? `${i},50` : '',
      i % 3 === 1 ? `${i},25` : '',
      i % 3 === 2 ? `${i},75` : '',
    ],
  }))

  let maxDateIndexAccessed = -1
  const trackedDateRows = new Proxy(baseRows, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        const idx = Number(prop)
        if (idx > maxDateIndexAccessed) maxDateIndexAccessed = idx
      }
      return Reflect.get(target, prop, receiver)
    },
  })

  const dateSamples = collectDateSamples(trackedDateRows, 0, 2)
  assert.equal(dateSamples.length, DATE_SAMPLE_LIMIT)
  assert.equal(dateSamples[0], baseRows[2].cells[0])
  // Starting at index 2, every even index is non-empty -> 30th sample is at index 2 + 29 * 2 = 60
  assert.equal(maxDateIndexAccessed, 60)

  let maxAmountIndexAccessed = -1
  const trackedAmountRows = new Proxy(baseRows, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        const idx = Number(prop)
        if (idx > maxAmountIndexAccessed) maxAmountIndexAccessed = idx
      }
      return Reflect.get(target, prop, receiver)
    },
  })

  const amountSamples = collectNumberSamples(
    trackedAmountRows,
    { amount: 2, debit: 3, credit: 4 },
    1,
  )
  assert.equal(amountSamples.length, NUMBER_SAMPLE_LIMIT)
  assert.equal(amountSamples[0], '1,25')
  assert.equal(amountSamples[1], '2,75')
  assert.equal(amountSamples[2], '3,50')
  // Exactly 1 non-empty value per row starting at index 1 -> 40th sample is at index 40
  assert.equal(maxAmountIndexAccessed, 40)

  assert.deepEqual(collectDateSamples(baseRows, -1), [])
  assert.deepEqual(collectNumberSamples(baseRows, { amount: -1, debit: -1, credit: -1 }), [])
})

test('prepareHistoryWithOptions reuses pre-parsed rawRows without re-parsing text and produces identical output', async () => {
  const csv = [
    'Estratto Bancario',
    'Data;Descrizione;Importo;Valuta',
    '05/01/2026;Stipendio;2.450,75;EUR',
    '10/01/2026;Hotel USD;-350,00;USD',
    '15/01/2026;Spesa;-84,30;EUR',
  ].join('\n')

  const delimiter = detectDelimiter(csv)
  const parsedRows = parseCsvRows(csv, delimiter)

  const fromText = await prepareHistoryWithOptions(csv, 'acc-reuse', [], {
    delimiter,
    headerRow: 1,
    dateFormat: 'DD/MM/YYYY',
    numberFormat: '1.234,56',
  })

  // Pass intentionally unparseable text (unclosed quote) to prove parseCsvRows is not called when rawRows is supplied
  const fromRows = await prepareHistoryWithOptions('"unclosed quote', 'acc-reuse', [], {
    delimiter,
    headerRow: 1,
    dateFormat: 'DD/MM/YYYY',
    numberFormat: '1.234,56',
    rawRows: parsedRows,
  })

  assert.deepEqual(fromRows, fromText)
})

test('prepareHistoryWithOptions skips format sample collection when explicit formats are provided', async () => {
  const header: RawCsvRow = { lineNumber: 1, cells: ['Data', 'Descrizione', 'Importo'] }
  const makeTrackedRows = () => {
    let dateReads = 0
    let amountReads = 0
    const rows: RawCsvRow[] = [
      header,
      ...[
        ['2026-01-05', 'Stipendio', '2450.75'],
        ['2026-01-10', 'Affitto', '-1150.00'],
      ].map((cells, i) => ({
        lineNumber: i + 2,
        cells: new Proxy(cells, {
          get(target, prop, receiver) {
            if (prop === '0') dateReads++
            if (prop === '2') amountReads++
            return Reflect.get(target, prop, receiver)
          },
        }),
      })),
    ]
    return { rows, counts: () => ({ dateReads, amountReads }) }
  }

  const auto = makeTrackedRows()
  await prepareHistoryWithOptions('', 'acc-auto', [], {
    delimiter: ',',
    headerRow: 0,
    rawRows: auto.rows,
  })

  const explicit = makeTrackedRows()
  await prepareHistoryWithOptions('', 'acc-explicit', [], {
    delimiter: ',',
    headerRow: 0,
    dateFormat: 'YYYY-MM-DD',
    numberFormat: '1,234.56',
    rawRows: explicit.rows,
  })

  assert.equal(auto.counts().dateReads, explicit.counts().dateReads + 2)
  assert.equal(auto.counts().amountReads, explicit.counts().amountReads + 2)
})

test('maps Description and Memo columns separately into label and notes, persists notes mapping, and skips duplicates on re-import', async () => {
  const csv = [
    'Date,Description,Memo,Amount,Currency',
    '2026-12-01,Trenitalia,Biglietto trasferta #viaggio-roma #rimborso,-48.50,EUR',
    '2026-12-02,Hotel Roma,Prenotazione hotel #viaggio-roma,-120.00,EUR',
    '2026-12-03,Supermercato,,-32.10,EUR',
  ].join('\n')

  const first = await prepareHistoryWithOptions(csv, 'acc-memo', [])
  assert.equal(first.errors.length, 0)
  assert.equal(first.movements.length, 3)
  assert.equal(first.movements[0].label, 'Trenitalia')
  assert.equal(first.movements[0].notes, 'Biglietto trasferta #viaggio-roma #rimborso')
  assert.equal(first.movements[1].label, 'Hotel Roma')
  assert.equal(first.movements[1].notes, 'Prenotazione hotel #viaggio-roma')
  assert.equal(first.movements[2].label, 'Supermercato')
  assert.equal('notes' in first.movements[2], false)

  // Re-importing the exact same CSV skips all 3 rows as duplicates (SHA-256 fingerprint preserved)
  const second = await prepareHistoryWithOptions(csv, 'acc-memo', first.movements)
  assert.equal(second.movements.length, 0)
  assert.equal(second.duplicates, 3)

  // SavedImportProfile persists and re-applies notes mapping across reordered headers
  const headers = ['Date', 'Description', 'Memo', 'Amount', 'Currency']
  const savedMapping = indicesToColumnMapping(headers, {
    date: 0,
    label: 1,
    notes: 2,
    amount: 3,
    debit: -1,
    credit: -1,
    currency: 4,
    fee: -1,
    state: -1,
    type: -1,
    externalId: -1,
  })
  assert.equal(savedMapping.notes, 'Memo')
  const reordered = applySavedColumnMapping(
    ['Currency', 'Memo', 'Amount', 'Date', 'Description'],
    savedMapping,
  )
  assert.equal(reordered.label, 4)
  assert.equal(reordered.notes, 1)
})

// Import as main did: "Memo" was the description and there was no notes column.
async function importedBeforeNotes(csv: string, account: string) {
  const headers = csv.split('\n')[0].split(',')
  const columns = { ...guessColumnIndices(headers), label: headers.indexOf('Memo'), notes: -1 }
  return (await prepareHistoryWithOptions(csv, account, [], { columns })).movements
}

for (const headers of [
  'Date,Payee,Memo,Amount',
  'Date,Memo,Payee,Amount',
  'Date,Narrative,Memo,Amount',
]) {
  test(`reimporting ${headers} recognizes movements saved with Memo as description`, async () => {
    const names = headers.split(',')
    const row = (values: Record<string, string>) => names.map((name) => values[name]).join(',')
    const csv = [
      headers,
      row({
        Date: '2026-12-01',
        Payee: 'Bar Uno',
        Narrative: 'Bar Uno',
        Memo: 'Carta 1234',
        Amount: '-3.00',
      }),
      row({
        Date: '2026-12-02',
        Payee: 'Forno Due',
        Narrative: 'Forno Due',
        Memo: 'Carta 1234',
        Amount: '-7.50',
      }),
    ].join('\n')
    const existing = await importedBeforeNotes(csv, 'acc-legacy')
    assert.equal(existing.length, 2)

    const again = await prepareHistoryWithOptions(csv, 'acc-legacy', existing)
    assert.equal(again.movements.length, 0)
    assert.equal(again.duplicates, 2)
  })
}

test('the Memo comparison keeps movements that really differ', async () => {
  const header = 'Date,Payee,Memo,Amount'
  const old = [header, '2026-12-01,Bar Uno,Carta 1234,-3.00'].join('\n')
  const existing = await importedBeforeNotes(old, 'acc-legacy')

  // Same day, amount and memo twice: the archive only covers one of them.
  const twice = [
    header,
    '2026-12-01,Bar Uno,Carta 1234,-3.00',
    '2026-12-01,Bar Due,Carta 1234,-3.00',
  ].join('\n')
  const partial = await prepareHistoryWithOptions(twice, 'acc-legacy', existing)
  assert.equal(partial.duplicates, 1)
  assert.deepEqual(
    partial.movements.map((m) => m.label),
    ['Bar Due'],
  )

  // Importing the same file once more adds nothing.
  const repeat = await prepareHistoryWithOptions(twice, 'acc-legacy', [
    ...existing,
    ...partial.movements,
  ])
  assert.equal(repeat.movements.length, 0)
  assert.equal(repeat.duplicates, 2)

  // Another date or amount with the same memo is a new movement.
  const other = [
    header,
    '2026-12-02,Bar Uno,Carta 1234,-3.00',
    '2026-12-01,Bar Uno,Carta 1234,-4.00',
  ].join('\n')
  const fresh = await prepareHistoryWithOptions(other, 'acc-legacy', existing)
  assert.equal(fresh.movements.length, 2)

  // Movements saved with Payee as description never match a different payee through the memo.
  const current = await prepareHistoryWithOptions(old, 'acc-new', [])
  const payee = [header, '2026-12-01,Bar Due,Carta 1234,-3.00'].join('\n')
  const different = await prepareHistoryWithOptions(payee, 'acc-new', current.movements)
  assert.equal(different.movements.length, 1)
})

test('a row already known by its payee does not use up the Memo match of another row', async () => {
  const header = 'Date,Payee,Memo,Amount'
  const existing = await importedBeforeNotes(
    [header, '2026-12-01,Bar Uno,Carta 1234,-3.00'].join('\n'),
    'acc-mixed',
  )
  const added = await prepareHistoryWithOptions(
    [header, '2026-12-01,Bar Due,Carta 1234,-3.00'].join('\n'),
    'acc-mixed',
    [],
  )
  const both = [
    header,
    '2026-12-01,Bar Due,Carta 1234,-3.00',
    '2026-12-01,Bar Uno,Carta 1234,-3.00',
  ].join('\n')

  const again = await prepareHistoryWithOptions(both, 'acc-mixed', [
    ...existing,
    ...added.movements,
  ])
  assert.equal(again.movements.length, 0)
  assert.equal(again.duplicates, 2)
})

test('imports USD CSV into a USD account without non_eur errors and flags GBP rows with expected currency message', async () => {
  const usdCsv = [
    'Date,Description,Amount,Currency',
    '2026-04-01,Client Invoice,1250.00,USD',
    '2026-04-02,Cloud Hosting,-$49.99,USD',
  ].join('\n')

  const usdResult = await prepareHistoryWithOptions(usdCsv, 'acc-usd', [], {
    delimiter: ',',
    headerRow: 0,
    dateFormat: 'YYYY-MM-DD',
    numberFormat: '1,234.56',
    expectedCurrency: 'USD',
  })

  assert.equal(usdResult.errors.length, 0)
  assert.equal(usdResult.nonEurCount, 0)
  assert.equal(usdResult.movements.length, 2)
  assert.equal(usdResult.movements[0].cents, 125_000)
  assert.equal(usdResult.movements[1].cents, -4_999)
  assert.equal(usdResult.netCents, 120_001)

  const gbpCsv = [
    'Date,Description,Amount,Currency',
    '2026-04-03,London Tube,-6.50,GBP',
    '2026-04-04,US Coffee,-4.25,USD',
  ].join('\n')

  const mismatchResult = await prepareHistoryWithOptions(gbpCsv, 'acc-usd', [], {
    delimiter: ',',
    headerRow: 0,
    dateFormat: 'YYYY-MM-DD',
    numberFormat: '1,234.56',
    expectedCurrency: 'USD',
  })

  assert.equal(mismatchResult.movements.length, 1)
  assert.equal(mismatchResult.errors.length, 1)
  assert.equal(mismatchResult.nonEurCount, 1)
  assert.equal(mismatchResult.errors[0].kind, 'non_eur')
  assert.match(mismatchResult.errors[0].reason, /GBP/)
  assert.match(mismatchResult.errors[0].reason, /USD/)
})

async function expectedCsvId(account: string, identity: unknown[]): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify([account, identity])),
  )
  return (
    'csv-' +
    Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  )
}

test('batched SHA-256 hashing matches direct digest for content and externalId identities and preserves skipped/duplicate counts', async () => {
  const csv = [
    'Data,Descrizione,Importo,Valuta,Stato,Tipo,ID',
    '2026-04-01,Caffe,-2.50,EUR,COMPLETED,CARD,',
    '2026-04-01,Caffe,-2.50,EUR,PENDING,CARD,',
    '2026-04-01,Caffe,-2.50,EUR,COMPLETED,CARD,',
    '2026-04-02,Bonifico,100.00,EUR,COMPLETED,TRANSFER,EXT-001',
    '2026-04-03,Bonifico duplicato,100.00,EUR,COMPLETED,TRANSFER,EXT-001',
  ].join('\n')

  const result = await prepareHistoryWithOptions(csv, 'acc-hash', [])

  assert.equal(result.rows, 5)
  assert.equal(result.skipped, 1)
  assert.equal(result.duplicates, 1)
  assert.equal(result.errors.length, 0)
  assert.equal(result.movements.length, 3)

  const fingerprint = JSON.stringify(['2026-04-01', 'Caffe', -250, 'CARD'])
  const expectedFirst = await expectedCsvId('acc-hash', ['content', fingerprint, 1])
  const expectedSecond = await expectedCsvId('acc-hash', ['content', fingerprint, 2])
  const expectedExternal = await expectedCsvId('acc-hash', ['external', 'EXT-001'])

  assert.equal(result.movements[0].id, expectedFirst)
  assert.equal(result.movements[1].id, expectedSecond)
  assert.equal(result.movements[2].id, expectedExternal)
  assert.equal(result.movements[2].label, 'Bonifico')
})

test('handles empty header-only CSV, single-row CSV, and multi-chunk boundaries without dropping rows', async () => {
  const emptyCsv = 'Data,Descrizione,Importo,Valuta'
  const emptyResult = await prepareHistoryWithOptions(emptyCsv, 'acc-empty', [])
  assert.equal(emptyResult.rows, 0)
  assert.equal(emptyResult.movements.length, 0)
  assert.equal(emptyResult.duplicates, 0)
  assert.equal(emptyResult.skipped, 0)
  assert.equal(emptyResult.dateRange, null)

  const singleCsv = 'Data,Descrizione,Importo,Valuta\n2026-05-01,Singolo,-10.00,EUR'
  const singleResult = await prepareHistoryWithOptions(singleCsv, 'acc-single', [])
  assert.equal(singleResult.rows, 1)
  assert.equal(singleResult.movements.length, 1)
  assert.equal(singleResult.movements[0].cents, -1000)

  const boundaryCounts = [
    HASH_CHUNK_SIZE - 1,
    HASH_CHUNK_SIZE,
    HASH_CHUNK_SIZE + 1,
    HASH_CHUNK_SIZE * 2 + 7,
  ]
  for (const count of boundaryCounts) {
    const lines = ['Data,Descrizione,Importo,Valuta,ID']
    for (let i = 0; i < count; i++) {
      const day = String((i % 28) + 1).padStart(2, '0')
      const month = String((Math.floor(i / 28) % 12) + 1).padStart(2, '0')
      lines.push(`2026-${month}-${day},Row ${i},-1.00,EUR,`)
    }
    const csv = lines.join('\n')
    const first = await prepareHistoryWithOptions(csv, 'acc-chunk', [])
    assert.equal(first.rows, count)
    assert.equal(first.movements.length, count)
    assert.equal(first.duplicates, 0)
    assert.equal(first.netCents, -count * 100)

    const reimport = await prepareHistoryWithOptions(csv, 'acc-chunk', first.movements)
    assert.equal(reimport.movements.length, 0)
    assert.equal(reimport.duplicates, count)
  }

  // Cross-chunk duplicate externalId: row 0 (chunk 0) vs row HASH_CHUNK_SIZE (chunk 1)
  const crossChunkLines = ['Data,Descrizione,Importo,Valuta,ID']
  for (let i = 0; i <= HASH_CHUNK_SIZE; i++) {
    const extId = i === 0 || i === HASH_CHUNK_SIZE ? 'SHARED-EXT' : `UNIQ-${i}`
    const label =
      i === 0 ? 'First Winner' : i === HASH_CHUNK_SIZE ? 'Second Duplicate' : `Item ${i}`
    crossChunkLines.push(`2026-06-01,${label},-5.00,EUR,${extId}`)
  }
  const crossChunk = await prepareHistoryWithOptions(crossChunkLines.join('\n'), 'acc-cross', [])
  assert.equal(crossChunk.rows, HASH_CHUNK_SIZE + 1)
  assert.equal(crossChunk.movements.length, HASH_CHUNK_SIZE)
  assert.equal(crossChunk.duplicates, 1)
  assert.equal(crossChunk.movements[0].label, 'First Winner')
})

test('a memo equal to the payee of another saved movement does not hide a new row', async () => {
  const header = 'Date,Payee,Memo,Amount'
  const first = '2026-12-01,PayPal,abbonamento,-9.99'
  const saved = (await prepareHistoryWithOptions([header, first].join('\n'), 'acc-memo', []))
    .movements
  assert.equal(saved.length, 1)

  const second = '2026-12-01,Edicola,PayPal,-9.99'
  for (const rows of [[second], [first, second], [second, first]]) {
    const result = await prepareHistoryWithOptions([header, ...rows].join('\n'), 'acc-memo', saved)
    assert.deepEqual(
      result.movements.map((m) => m.label),
      ['Edicola'],
    )
    assert.equal(result.duplicates, rows.length - 1)
  }
})

test('amounts with a currency code or kr are read on the right account and refused on another', async () => {
  const run = (amount: string, expectedCurrency: string, numberFormat: '1.234,56' | '1,234.56') =>
    prepareHistoryWithOptions(
      `Data;Descrizione;Importo\n2026-12-01;Esempio;${amount}`,
      `acc-${expectedCurrency}`,
      [],
      { delimiter: ';', headerRow: 0, dateFormat: 'YYYY-MM-DD', numberFormat, expectedCurrency },
    )
  for (const [amount, currency, format, cents] of [
    ['CHF -12.50', 'CHF', '1,234.56', -1250],
    ['-12,50 kr', 'SEK', '1.234,56', -1250],
    ['-12,50 kr.', 'DKK', '1.234,56', -1250],
    ['￥1200', 'JPY', '1,234.56', 120_000],
    ['-1.234,56 EUR', 'EUR', '1.234,56', -123_456],
  ] as const) {
    const read = await run(amount, currency, format)
    assert.deepEqual(
      read.movements.map((m) => m.cents),
      [cents],
      amount,
    )
    const refused = await run(amount, 'USD', format)
    assert.equal(refused.movements.length, 0, amount)
    assert.equal(refused.errors[0].kind, 'non_eur', amount)
  }
  // Letters that are not a currency still make the amount invalid.
  assert.ok(Number.isNaN(parseFormattedMoney('12,50 krona', '1.234,56')))
  assert.ok(Number.isNaN(parseFormattedMoney('XCHF 12.50', '1,234.56')))
  assert.equal(detectNumberFormat(['CHF 1,234.50', 'CHF 10.00']), '1,234.56')
})
