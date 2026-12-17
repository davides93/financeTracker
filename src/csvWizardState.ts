import {
  applySavedColumnMapping,
  detectDateFormat,
  detectNumberFormat,
  guessColumnIndices,
} from './historyImport.ts'
import type { CsvColumnIndices, RawCsvRow } from './historyImport.ts'
import type { CsvDateFormat, CsvNumberFormat, SavedImportProfile } from './ledgerVault.ts'

export type ManualOverrides = {
  columns: Partial<Record<keyof CsvColumnIndices, boolean>>
  dateFormat: boolean
  numberFormat: boolean
  defaultCurrency: boolean
  skipInvalidRows: boolean
}

export function createEmptyManualOverrides(): ManualOverrides {
  return {
    columns: {},
    dateFormat: false,
    numberFormat: false,
    defaultCurrency: false,
    skipInvalidRows: false,
  }
}

export function hasManualOverrides(overrides: ManualOverrides): boolean {
  return (
    overrides.dateFormat ||
    overrides.numberFormat ||
    overrides.defaultCurrency ||
    overrides.skipInvalidRows ||
    Object.values(overrides.columns).some(Boolean)
  )
}

export type WizardRowSettings = {
  headerRow: number
  columns: CsvColumnIndices
  dateFormat: CsvDateFormat
  numberFormat: CsvNumberFormat
  defaultCurrency: 'EUR' | ''
  skipInvalidRows: boolean
  appliedSavedProfile: boolean
}

const COLUMN_KEYS: (keyof CsvColumnIndices)[] = [
  'date',
  'label',
  'amount',
  'debit',
  'credit',
  'currency',
  'fee',
  'state',
  'type',
  'externalId',
]

export function resolveRowSettings(params: {
  rows: RawCsvRow[]
  chosenHeaderRow: number
  saved?: SavedImportProfile
  current?: {
    columns: CsvColumnIndices
    dateFormat: CsvDateFormat
    numberFormat: CsvNumberFormat
    defaultCurrency: 'EUR' | ''
    skipInvalidRows: boolean
  }
  overrides?: ManualOverrides
}): WizardRowSettings {
  const { rows, chosenHeaderRow, saved, current, overrides } = params
  const clampedHeader = Math.max(0, Math.min(chosenHeaderRow, Math.max(0, rows.length - 1)))
  const headerCells = rows[clampedHeader]?.cells ?? []
  const dataRows = rows.slice(clampedHeader + 1)

  const preserveManual = Boolean(current && overrides && hasManualOverrides(overrides))
  const useSaved = Boolean(saved) && !preserveManual

  let nextColumns: CsvColumnIndices
  let nextDateFormat: CsvDateFormat
  let nextNumberFormat: CsvNumberFormat
  let nextDefaultCurrency: 'EUR' | ''
  let nextSkipInvalidRows: boolean

  if (useSaved && saved) {
    nextColumns = applySavedColumnMapping(headerCells, saved.columns)
    nextDateFormat = saved.dateFormat
    nextNumberFormat = saved.numberFormat
    nextDefaultCurrency = saved.defaultCurrency
    nextSkipInvalidRows = saved.skipInvalidRows
  } else {
    const guessed = guessColumnIndices(headerCells)
    nextColumns = { ...guessed }

    if (preserveManual && current && overrides) {
      for (const key of COLUMN_KEYS) {
        if (overrides.columns[key]) {
          const idx = current.columns[key]
          nextColumns[key] = idx >= 0 && idx < headerCells.length ? idx : -1
        }
      }
    }

    const dateSamples = dataRows
      .map(r => (nextColumns.date >= 0 ? (r.cells[nextColumns.date] ?? '') : ''))
      .filter(Boolean)
    const amountSamples = dataRows
      .flatMap(r => [
        nextColumns.amount >= 0 ? (r.cells[nextColumns.amount] ?? '') : '',
        nextColumns.debit >= 0 ? (r.cells[nextColumns.debit] ?? '') : '',
        nextColumns.credit >= 0 ? (r.cells[nextColumns.credit] ?? '') : '',
      ])
      .filter(Boolean)

    nextDateFormat =
      preserveManual && current && overrides?.dateFormat
        ? current.dateFormat
        : detectDateFormat(dateSamples)
    nextNumberFormat =
      preserveManual && current && overrides?.numberFormat
        ? current.numberFormat
        : detectNumberFormat(amountSamples)
    nextDefaultCurrency =
      preserveManual && current && overrides?.defaultCurrency
        ? current.defaultCurrency
        : 'EUR'
    nextSkipInvalidRows =
      preserveManual && current && overrides?.skipInvalidRows
        ? current.skipInvalidRows
        : true
  }

  return {
    headerRow: clampedHeader,
    columns: nextColumns,
    dateFormat: nextDateFormat,
    numberFormat: nextNumberFormat,
    defaultCurrency: nextDefaultCurrency,
    skipInvalidRows: nextSkipInvalidRows,
    appliedSavedProfile: useSaved,
  }
}
