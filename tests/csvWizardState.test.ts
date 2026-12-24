import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCsvRows } from '../src/historyImport.ts'
import type { SavedImportProfile } from '../src/ledgerVault.ts'
import {
  createEmptyManualOverrides,
  hasManualOverrides,
  resolveRowSettings,
} from '../src/csvWizardState.ts'

const savedProfile: SavedImportProfile = {
  delimiter: ';',
  headerRow: 0,
  dateFormat: 'DD/MM/YYYY',
  numberFormat: '1.234,56',
  defaultCurrency: 'EUR',
  skipInvalidRows: true,
  columns: {
    date: 'Data',
    label: 'Descrizione',
    amount: 'Importo',
  },
}

test('applies saved profile when no manual overrides are active', () => {
  const rows = parseCsvRows(
    [
      'Data;Descrizione;Importo',
      '15/01/2026;Spesa;-45,20',
    ].join('\n'),
    ';',
  )

  const resolved = resolveRowSettings({
    rows,
    chosenHeaderRow: 0,
    saved: savedProfile,
    overrides: createEmptyManualOverrides(),
  })

  assert.equal(resolved.appliedSavedProfile, true)
  assert.equal(resolved.columns.date, 0)
  assert.equal(resolved.columns.label, 1)
  assert.equal(resolved.columns.amount, 2)
  assert.equal(resolved.dateFormat, 'DD/MM/YYYY')
  assert.equal(resolved.numberFormat, '1.234,56')
  assert.equal(resolved.defaultCurrency, 'EUR')
  assert.equal(resolved.skipInvalidRows, true)
})

test('preserves manual column and format overrides when delimiter or header row changes even if saved profile exists', () => {
  const rows = parseCsvRows(
    [
      'Preambolo banca',
      'ColA,ColB,ColC,ColD',
      '01/15/2026,Note,Esselunga,-45.20',
    ].join('\n'),
    ',',
  )

  const overrides = {
    ...createEmptyManualOverrides(),
    columns: { date: true, label: true, amount: true },
    dateFormat: true,
    numberFormat: true,
    defaultCurrency: true,
    skipInvalidRows: true,
  }
  assert.equal(hasManualOverrides(overrides), true)

  const resolved = resolveRowSettings({
    rows,
    chosenHeaderRow: 1,
    saved: savedProfile,
    current: {
      columns: {
        date: 0,
        label: 2,
        amount: 3,
        debit: -1,
        credit: -1,
        currency: -1,
        fee: -1,
        state: -1,
        type: -1,
        externalId: -1,
        notes: -1,
      },
      dateFormat: 'MM/DD/YYYY',
      numberFormat: '1,234.56',
      defaultCurrency: '',
      skipInvalidRows: false,
    },
    overrides,
  })

  assert.equal(resolved.appliedSavedProfile, false)
  assert.equal(resolved.headerRow, 1)
  assert.equal(resolved.columns.date, 0)
  assert.equal(resolved.columns.label, 2)
  assert.equal(resolved.columns.amount, 3)
  assert.equal(resolved.dateFormat, 'MM/DD/YYYY')
  assert.equal(resolved.numberFormat, '1,234.56')
  assert.equal(resolved.defaultCurrency, '')
  assert.equal(resolved.skipInvalidRows, false)
})

test('clamps out-of-range manual column override safely to -1 when delimiter change reduces column count', () => {
  const rows = parseCsvRows(
    [
      'Data;Descrizione;Importo',
      '2026-01-15;Esselunga;-45,20',
    ].join('\n'),
    ',',
  )

  const overrides = {
    ...createEmptyManualOverrides(),
    columns: { amount: true },
    dateFormat: true,
  }

  const resolved = resolveRowSettings({
    rows,
    chosenHeaderRow: 0,
    saved: savedProfile,
    current: {
      columns: {
        date: 0,
        label: 1,
        amount: 2,
        debit: -1,
        credit: -1,
        currency: -1,
        fee: -1,
        state: -1,
        type: -1,
        externalId: -1,
        notes: -1,
      },
      dateFormat: 'YYYY-MM-DD',
      numberFormat: '1.234,56',
      defaultCurrency: 'EUR',
      skipInvalidRows: true,
    },
    overrides,
  })

  // With wrong delimiter (','), each row has only 1 cell so index 2 is out of range -> -1
  assert.equal(resolved.columns.amount, -1)
  assert.equal(resolved.dateFormat, 'YYYY-MM-DD')
  assert.equal(resolved.appliedSavedProfile, false)
})
