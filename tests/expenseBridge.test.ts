import assert from 'node:assert/strict'
import test from 'node:test'
import { applyImportBatch, prepareHistoryWithOptions } from '../src/historyImport.ts'
import type { Ledger } from '../src/ledgerVault.ts'

test('Expense Tracker reuses and creates categories and records EUR outflows once', async () => {
  const csv =
    '\uFEFFDate,Description,Category,Amount,Currency\r\n"2026-03-04","Pane, latte","Spesa","20.50","EUR"\r\n"2026-03-04","Treno","Viaggi","11","EUR"\r\n"2026-03-04","Taxi","Esclusa","7","USD"'
  const ledger: Ledger = {
    accounts: [{ id: 'c', name: 'Conto', provider: 'Altro', opening: 0 }],
    movements: [],
    spaces: [],
    categories: [{ id: 'food', name: 'SPESA' }],
  }
  const opts = { expenseTracker: true, categories: ledger.categories } as const
  const first = await prepareHistoryWithOptions(csv, 'c', [], opts)
  assert.equal(first.movements.length, 2)
  assert.equal(first.movements[0].categoryId, 'food')
  assert.equal(first.movements[0].cents, -2050)
  assert.equal(first.nonEurCount, 1)
  assert.deepEqual(
    first.newCategories?.map((category) => category.name),
    ['Viaggi'],
  )
  const saved = applyImportBatch(ledger, {
    account: 'c',
    fileName: 'expenses.csv',
    movements: first.movements,
    newCategories: first.newCategories,
    saveMapping: false,
    profile: {
      delimiter: ',',
      headerRow: 0,
      dateFormat: 'YYYY-MM-DD',
      numberFormat: '1,234.56',
      defaultCurrency: 'EUR',
      skipInvalidRows: true,
      columns: { date: 'Date', label: 'Description', amount: 'Amount' },
    },
  })
  assert.equal(
    saved.categories?.find((category) => category.id === saved.movements[1].categoryId)?.name,
    'Viaggi',
  )
  assert.equal(saved.importMappings, undefined)
  const again = await prepareHistoryWithOptions(csv, 'c', saved.movements, opts)
  assert.equal(again.duplicates, 2)
  assert.equal(again.newCategories, undefined)
  assert.equal((await prepareHistoryWithOptions(csv, 'c', [])).movements[0].cents, 2050)
})
