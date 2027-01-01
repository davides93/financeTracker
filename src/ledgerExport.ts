import { accountCurrency } from './formatters.ts'
import type { Ledger } from './ledgerVault.ts'

const FORMULA_PREFIX = /^[\t\r ]*[=+\-@]|^[\t\r]/
// Spreadsheets that split on `;` (Italian Excel) ignore quotes that do not open a cell, so text
// after a separator or a line break can start a new cell of its own.
const FORMULA_AFTER_SEPARATOR = /([;\t\r\n]\s*)(?=[=+\-@])/g

export function sanitizeCsvText(value: string): string {
  const safe = value.replace(FORMULA_AFTER_SEPARATOR, "$1'")
  return FORMULA_PREFIX.test(value) ? `'${safe}` : safe
}

export function escapeCsvField(value: string): string {
  if (/[",;\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`
  }
  return value
}

export function formatCsvTextCell(value: string): string {
  return escapeCsvField(sanitizeCsvText(value))
}

export function formatCsvAmount(cents: number): string {
  return (cents / 100).toFixed(2)
}

function csvRow(cells: string[]): string {
  return cells.join(',')
}

export function exportAccountsCsv(ledger: Ledger): string {
  const totals = new Map<string, number>()
  for (const movement of ledger.movements) {
    totals.set(movement.account, (totals.get(movement.account) ?? 0) + movement.cents)
  }
  const rows = [
    csvRow(['id', 'nome', 'istituto', 'saldo_iniziale', 'saldo_attuale', 'valuta']),
    ...ledger.accounts.map((account) => {
      const current = account.opening + (totals.get(account.id) ?? 0)
      return csvRow([
        formatCsvTextCell(account.id),
        formatCsvTextCell(account.name),
        formatCsvTextCell(account.provider),
        formatCsvAmount(account.opening),
        formatCsvAmount(current),
        formatCsvTextCell(accountCurrency(account)),
      ])
    }),
  ]
  return `${rows.join('\r\n')}\r\n`
}

export function exportMovementsCsv(ledger: Ledger): string {
  const accountsById = new Map(ledger.accounts.map((account) => [account.id, account]))
  const sorted = [...ledger.movements].sort(
    (a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id),
  )
  const rows = [
    csvRow(['data', 'conto', 'istituto', 'tipo', 'descrizione', 'importo', 'valuta']),
    ...sorted.map((movement) => {
      const account = accountsById.get(movement.account)
      return csvRow([
        formatCsvTextCell(movement.date),
        formatCsvTextCell(account?.name ?? 'Conto'),
        formatCsvTextCell(account?.provider ?? ''),
        formatCsvTextCell(movement.kind),
        formatCsvTextCell(movement.label),
        formatCsvAmount(movement.cents),
        formatCsvTextCell(account ? accountCurrency(account) : 'EUR'),
      ])
    }),
  ]
  return `${rows.join('\r\n')}\r\n`
}

export function exportReadableJson(ledger: Ledger, exportedAt = new Date().toISOString()): string {
  return `${JSON.stringify({ format: 'orizzonte-ledger-plain-v1', exportedAt, ledger }, null, 2)}\n`
}
