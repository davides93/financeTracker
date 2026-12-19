import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareHistoryWithOptions } from '../src/historyImport.ts'
test('Expense Tracker CSV retains categories and books positive amounts as outflows exactly once', async () => {
  const csv = '\uFEFFDate,Description,Category,Amount,Currency\r\n"2026-03-04","Pane, latte","Spesa","20.50","EUR"\r\n"2026-03-04","Taxi","Viaggi","11","USD"'
  const first = await prepareHistoryWithOptions(csv, 'c', [], {expenseTracker:true})
  assert.equal(first.movements.length, 1)
  assert.equal(first.movements[0].category, 'Spesa')
  assert.equal(first.movements[0].cents, -2050)
  assert.equal(first.nonEurCount, 1)
  const again = await prepareHistoryWithOptions(csv, 'c', first.movements, {expenseTracker:true})
  assert.equal(again.duplicates, 1)
  assert.equal((await prepareHistoryWithOptions(csv,'c',[])).movements[0].cents,2050)
})
