import { accountCurrency, DEFAULT_CURRENCY } from './formatters.ts'
import type { Ledger, Movement } from './ledgerVault.ts'
import { convertCentsToEur } from './netWorth.ts'

/** Accounts and manual rates needed to read a movement amount in EUR. */
export type EurRates = Pick<Ledger, 'accounts' | 'fxRatesToEur'>

/** `eurCents` is null when the account currency has no rate: never add the raw amount to a EUR total. */
export function createEurConverter({ accounts, fxRatesToEur }: EurRates) {
  const currencies = new Map(accounts.map((a) => [a.id, accountCurrency(a)]))
  return (movement: Movement): { eurCents: number | null; currency: string } => {
    const currency = currencies.get(movement.account) ?? DEFAULT_CURRENCY
    return {
      eurCents: convertCentsToEur(movement.cents, currency, fxRatesToEur)?.eurCents ?? null,
      currency,
    }
  }
}
