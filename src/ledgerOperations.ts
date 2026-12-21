import { accountCurrency, DEFAULT_CURRENCY, normalizeCurrency } from './formatters.ts'
import type { Account, FxRateToEur, Ledger, Movement, SharedExpense, Space } from './ledgerVault'

export const MAX_HISTORY = 30
export const CROSS_CURRENCY_TRANSFER_ERROR =
  'I trasferimenti tra conti in valute diverse non sono supportati. Registra separatamente uscita ed entrata nelle rispettive valute.'

function currencyForAccount(accounts: readonly Account[], accountId: string): string {
  return accountCurrency(accounts.find(a => a.id === accountId))
}

export type HistorySnapshot = {
  ledger: Ledger
  label: string
}

export type LedgerHistory = {
  past: HistorySnapshot[]
  future: HistorySnapshot[]
}

export const emptyHistory = (): LedgerHistory => ({ past: [], future: [] })

export function pushHistory(history: LedgerHistory, previousLedger: Ledger, label: string): LedgerHistory {
  const past = [...history.past, { ledger: previousLedger, label }].slice(-MAX_HISTORY)
  return { past, future: [] }
}

export function popUndo(history: LedgerHistory, currentLedger: Ledger): { target: HistorySnapshot; history: LedgerHistory } | null {
  if (history.past.length === 0) return null
  const target = history.past[history.past.length - 1]
  const past = history.past.slice(0, -1)
  const future = [...history.future, { ledger: currentLedger, label: target.label }].slice(-MAX_HISTORY)
  return { target, history: { past, future } }
}

export function popRedo(history: LedgerHistory, currentLedger: Ledger): { target: HistorySnapshot; history: LedgerHistory } | null {
  if (history.future.length === 0) return null
  const target = history.future[history.future.length - 1]
  const future = history.future.slice(0, -1)
  const past = [...history.past, { ledger: currentLedger, label: target.label }].slice(-MAX_HISTORY)
  return { target, history: { past, future } }
}

export function parseCents(value: string): number {
  const normalized = value.trim().replace(',', '.')
  if (!/^-?\d{1,9}(\.\d{1,2})?$/.test(normalized)) {
    throw new Error('Inserisci un importo con al massimo due decimali.')
  }
  return Math.round(Number(normalized) * 100)
}

export function formatCentsInput(cents: number): string {
  const abs = Math.abs(cents)
  const sign = cents < 0 ? '-' : ''
  const units = Math.floor(abs / 100)
  const remainder = abs % 100
  return remainder === 0 ? `${sign}${units}` : `${sign}${units}.${String(remainder).padStart(2, '0')}`
}

export function accountBalance(ledger: Ledger, accountId: string): number {
  const account = ledger.accounts.find(a => a.id === accountId)
  if (!account) return 0
  return account.opening + ledger.movements.filter(m => m.account === accountId).reduce((sum, m) => sum + m.cents, 0)
}

export function sharedSpaceNet(space: Space): number {
  return space.expenses.reduce(
    (sum, expense) => sum + (expense.payer === 'me' ? Math.floor(expense.cents / 2) : -Math.ceil(expense.cents / 2)),
    0,
  )
}

export function findTransferPair(movements: Movement[], movement: Movement): Movement | undefined {
  if (!movement.transferGroup) return undefined
  return movements.find(m => m.id !== movement.id && m.transferGroup === movement.transferGroup)
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(value)
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value
}

function stripTransferGroup(movement: Movement): Movement {
  const { transferGroup: _removed, ...rest } = movement
  return { ...rest, kind: movement.cents < 0 ? 'expense' : 'income' }
}

function cleanupOrphanTransfers(movements: Movement[], accounts?: readonly Account[]): Movement[] {
  const groupCounts = new Map<string, Movement[]>()
  for (const m of movements) {
    if (!m.transferGroup) continue
    const list = groupCounts.get(m.transferGroup) ?? []
    list.push(m)
    groupCounts.set(m.transferGroup, list)
  }
  const toUnlink = new Set<string>()
  for (const [group, legs] of groupCounts.entries()) {
    if (
      legs.length !== 2 ||
      legs[0].account === legs[1].account ||
      (accounts && currencyForAccount(accounts, legs[0].account) !== currencyForAccount(accounts, legs[1].account))
    ) {
      toUnlink.add(group)
    }
  }
  if (toUnlink.size === 0) return movements
  return movements.map(m => (m.transferGroup && toUnlink.has(m.transferGroup) ? stripTransferGroup(m) : m))
}

export function addAccount(
  ledger: Ledger,
  input: { name: string; provider: string; opening: number; currency?: string },
  id: string = crypto.randomUUID(),
): Ledger {
  const name = input.name.trim()
  const provider = input.provider.trim()
  if (!name) throw new Error('Inserisci un nome.')
  const currency = normalizeCurrency(input.currency)
  const account: Account = { id, name, provider: provider || 'Altro', opening: input.opening, currency }
  return { ...ledger, accounts: [...ledger.accounts, account] }
}

export function updateAccount(
  ledger: Ledger,
  accountId: string,
  input: { name: string; provider: string; opening: number; currency?: string },
): Ledger {
  const name = input.name.trim()
  const provider = input.provider.trim()
  if (!name) throw new Error('Inserisci un nome.')
  const existing = ledger.accounts.find(a => a.id === accountId)
  if (!existing) throw new Error('Conto non trovato.')
  const nextCurrency = input.currency !== undefined ? normalizeCurrency(input.currency) : accountCurrency(existing)
  if (nextCurrency !== accountCurrency(existing)) {
    const hasCrossCurrencyTransfer = ledger.movements.some(m => {
      if (m.account !== accountId || !m.transferGroup) return false
      const pair = findTransferPair(ledger.movements, m)
      return Boolean(pair && currencyForAccount(ledger.accounts, pair.account) !== nextCurrency)
    })
    if (hasCrossCurrencyTransfer) {
      throw new Error('Impossibile cambiare la valuta di un conto con trasferimenti collegati in un’altra valuta. Scollega prima i trasferimenti.')
    }
  }
  return {
    ...ledger,
    accounts: ledger.accounts.map(a =>
      a.id === accountId
        ? {
            ...a,
            name,
            provider: provider || a.provider,
            opening: input.opening,
            ...(input.currency !== undefined ? { currency: nextCurrency } : {}),
          }
        : a,
    ),
  }
}

export function setFxRatesToEur(
  ledger: Ledger,
  rates: Record<string, number>,
  updatedAt: string = new Date().toISOString(),
): Ledger {
  const nextRates: Record<string, FxRateToEur> = { ...(ledger.fxRatesToEur ?? {}) }
  for (const [rawCode, rate] of Object.entries(rates)) {
    const code = normalizeCurrency(rawCode)
    if (code === DEFAULT_CURRENCY) continue
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
      throw new Error(`Inserisci un tasso di cambio positivo per ${code}.`)
    }
    nextRates[code] = { rate, updatedAt }
  }
  return { ...ledger, fxRatesToEur: nextRates }
}

export function deleteAccount(
  ledger: Ledger,
  accountId: string,
  options: { mode: 'empty' | 'reassign' | 'cascade'; targetAccountId?: string } = { mode: 'empty' },
): Ledger {
  if (!ledger.accounts.some(a => a.id === accountId)) throw new Error('Conto non trovato.')
  const referencing = ledger.movements.filter(m => m.account === accountId)
  if (referencing.length > 0 && options.mode === 'empty') {
    throw new Error('Questo conto contiene movimenti. Spostali su un altro conto o conferma l’eliminazione a cascata.')
  }
  const remainingAccounts = ledger.accounts.filter(a => a.id !== accountId)
  if (options.mode === 'reassign' && referencing.length > 0) {
    const target = options.targetAccountId
    if (!target || target === accountId || !remainingAccounts.some(a => a.id === target)) {
      throw new Error('Scegli un altro conto valido su cui spostare i movimenti.')
    }
    const reassigned = ledger.movements.map(m => (m.account === accountId ? { ...m, account: target } : m))
    return { ...ledger, accounts: remainingAccounts, movements: cleanupOrphanTransfers(reassigned, remainingAccounts) }
  }
  if (options.mode === 'cascade') {
    const kept = ledger.movements.filter(m => m.account !== accountId)
    return { ...ledger, accounts: remainingAccounts, movements: cleanupOrphanTransfers(kept) }
  }
  return { ...ledger, accounts: remainingAccounts }
}

export function addMovement(
  ledger: Ledger,
  input: {
    account: string
    date: string
    label: string
    amount: number
    kind: Movement['kind']
    targetAccount?: string
    categoryId?: string
  },
  ids?: { primary?: string; paired?: string; transferGroup?: string },
): Ledger {
  const label = input.label.trim()
  if (!label || input.amount <= 0) throw new Error('Inserisci descrizione e importo positivo.')
  if (!validDate(input.date)) throw new Error('Inserisci una data valida.')
  if (!ledger.accounts.some(a => a.id === input.account)) throw new Error('Conto non valido.')
  const primaryId = ids?.primary ?? crypto.randomUUID()
  if (input.kind === 'transfer') {
    const target = input.targetAccount ?? ''
    if (!target || target === input.account || !ledger.accounts.some(a => a.id === target)) {
      throw new Error('Scegli un conto di destinazione diverso.')
    }
    if (currencyForAccount(ledger.accounts, input.account) !== currencyForAccount(ledger.accounts, target)) {
      throw new Error(CROSS_CURRENCY_TRANSFER_ERROR)
    }
    const transferGroup = ids?.transferGroup ?? crypto.randomUUID()
    const pairedId = ids?.paired ?? crypto.randomUUID()
    const outgoing: Movement = {
      id: primaryId,
      account: input.account,
      date: input.date,
      label,
      kind: 'transfer',
      cents: -input.amount,
      transferGroup,
    }
    const incoming: Movement = {
      id: pairedId,
      account: target,
      date: input.date,
      label,
      kind: 'transfer',
      cents: input.amount,
      transferGroup,
    }
    return { ...ledger, movements: [...ledger.movements, outgoing, incoming] }
  }
  const movement: Movement = {
    id: primaryId,
    account: input.account,
    date: input.date,
    label,
    kind: input.kind,
    cents: input.kind === 'income' ? input.amount : -input.amount,
    ...(input.categoryId ? { categoryId: input.categoryId } : {}),
  }
  return { ...ledger, movements: [...ledger.movements, movement] }
}

export function updateMovement(
  ledger: Ledger,
  movementId: string,
  input: {
    account: string
    date: string
    label: string
    amount: number
    kind: Movement['kind']
    targetAccount?: string
  },
  ids?: { paired?: string; transferGroup?: string },
): Ledger {
  const existing = ledger.movements.find(m => m.id === movementId)
  if (!existing) throw new Error('Movimento non trovato.')
  const label = input.label.trim()
  if (!label || input.amount <= 0) throw new Error('Inserisci descrizione e importo positivo.')
  if (!validDate(input.date)) throw new Error('Inserisci una data valida.')
  if (!ledger.accounts.some(a => a.id === input.account)) throw new Error('Conto non valido.')

  const pair = findTransferPair(ledger.movements, existing)
  if (pair && existing.transferGroup) {
    const target = input.targetAccount ?? (existing.cents < 0 ? pair.account : existing.account)
    const source = input.account
    if (!target || target === source || !ledger.accounts.some(a => a.id === target)) {
      throw new Error('Scegli due conti diversi per il trasferimento.')
    }
    if (currencyForAccount(ledger.accounts, source) !== currencyForAccount(ledger.accounts, target)) {
      throw new Error(CROSS_CURRENCY_TRANSFER_ERROR)
    }
    const outLegId = existing.cents < 0 ? existing.id : pair.id
    const inLegId = existing.cents < 0 ? pair.id : existing.id
    return {
      ...ledger,
      movements: ledger.movements.map(m => {
        if (m.id === outLegId) {
          return { ...m, account: source, date: input.date, label, kind: 'transfer', cents: -input.amount }
        }
        if (m.id === inLegId) {
          return { ...m, account: target, date: input.date, label, kind: 'transfer', cents: input.amount }
        }
        return m
      }),
    }
  }

  if (input.kind === 'transfer') {
    const target = input.targetAccount ?? ''
    if (target) {
      if (target === input.account || !ledger.accounts.some(a => a.id === target)) {
        throw new Error('Scegli un conto di destinazione diverso.')
      }
      if (currencyForAccount(ledger.accounts, input.account) !== currencyForAccount(ledger.accounts, target)) {
        throw new Error(CROSS_CURRENCY_TRANSFER_ERROR)
      }
      const transferGroup = ids?.transferGroup ?? crypto.randomUUID()
      const pairedId = ids?.paired ?? crypto.randomUUID()
      const updatedOutgoing: Movement = {
        ...existing,
        account: input.account,
        date: input.date,
        label,
        kind: 'transfer',
        cents: -input.amount,
        transferGroup,
      }
      const pairedIncoming: Movement = {
        id: pairedId,
        account: target,
        date: input.date,
        label,
        kind: 'transfer',
        cents: input.amount,
        transferGroup,
      }
      return {
        ...ledger,
        movements: [...ledger.movements.map(m => (m.id === movementId ? updatedOutgoing : m)), pairedIncoming],
      }
    }
    // Legacy unlinked transfer edited without specifying a destination preserves its original sign
    return {
      ...ledger,
      movements: ledger.movements.map(m =>
        m.id === movementId
          ? { ...m, account: input.account, date: input.date, label, kind: 'transfer', cents: existing.cents < 0 ? -input.amount : input.amount }
          : m,
      ),
    }
  }

  return {
    ...ledger,
    movements: ledger.movements.map(m =>
      m.id === movementId
        ? { ...m, account: input.account, date: input.date, label, kind: input.kind, cents: input.kind === 'income' ? input.amount : -input.amount }
        : m,
    ),
  }
}

export function deleteMovement(ledger: Ledger, movementId: string): Ledger {
  const target = ledger.movements.find(m => m.id === movementId)
  if (!target) throw new Error('Movimento non trovato.')
  if (target.transferGroup) {
    return {
      ...ledger,
      movements: ledger.movements.filter(m => m.transferGroup !== target.transferGroup),
    }
  }
  return { ...ledger, movements: ledger.movements.filter(m => m.id !== movementId) }
}

export function canLinkAsTransfer(movements: Movement[], selectedIds: string[]): boolean {
  if (selectedIds.length !== 2) return false
  const [a, b] = selectedIds.map(id => movements.find(m => m.id === id))
  if (!a || !b || a.id === b.id) return false
  if (a.transferGroup || b.transferGroup) return false
  if (a.account === b.account) return false
  return (a.cents < 0 && b.cents > 0) || (a.cents > 0 && b.cents < 0)
}

export function linkMovementsAsTransfer(
  ledger: Ledger,
  idA: string,
  idB: string,
  transferGroup: string = crypto.randomUUID(),
): Ledger {
  const a = ledger.movements.find(m => m.id === idA)
  const b = ledger.movements.find(m => m.id === idB)
  if (!a || !b || a.id === b.id) throw new Error('Seleziona due movimenti distinti.')
  if (a.transferGroup || b.transferGroup) throw new Error('Uno dei movimenti è già collegato a un trasferimento.')
  if (a.account === b.account) throw new Error('I due movimenti devono appartenere a conti diversi.')
  if (currencyForAccount(ledger.accounts, a.account) !== currencyForAccount(ledger.accounts, b.account)) {
    throw new Error(CROSS_CURRENCY_TRANSFER_ERROR)
  }
  if (!((a.cents < 0 && b.cents > 0) || (a.cents > 0 && b.cents < 0))) {
    throw new Error('I due movimenti devono avere segno opposto.')
  }
  return {
    ...ledger,
    movements: ledger.movements.map(m =>
      m.id === idA || m.id === idB ? { ...m, kind: 'transfer', transferGroup } : m,
    ),
  }
}

export function unlinkTransfer(ledger: Ledger, transferGroup: string): Ledger {
  if (!ledger.movements.some(m => m.transferGroup === transferGroup)) {
    throw new Error('Trasferimento collegato non trovato.')
  }
  return {
    ...ledger,
    movements: ledger.movements.map(m => (m.transferGroup === transferGroup ? stripTransferGroup(m) : m)),
  }
}

export function bulkDeleteMovements(ledger: Ledger, ids: string[]): Ledger {
  const selected = new Set(ids)
  if (selected.size === 0) throw new Error('Seleziona almeno un movimento.')
  const linkedGroups = new Set<string>()
  for (const m of ledger.movements) {
    if (selected.has(m.id) && m.transferGroup) linkedGroups.add(m.transferGroup)
  }
  return {
    ...ledger,
    movements: ledger.movements.filter(
      m => !selected.has(m.id) && (!m.transferGroup || !linkedGroups.has(m.transferGroup)),
    ),
  }
}

export function bulkUpdateMovements(
  ledger: Ledger,
  ids: string[],
  patch: { account?: string; date?: string },
): Ledger {
  const selected = new Set(ids)
  if (selected.size === 0) throw new Error('Seleziona almeno un movimento.')
  const nextAccount = patch.account?.trim() || undefined
  const nextDate = patch.date?.trim() || undefined
  if (!nextAccount && !nextDate) throw new Error('Scegli almeno un campo da aggiornare (conto o data).')
  if (nextAccount && !ledger.accounts.some(a => a.id === nextAccount)) throw new Error('Conto non valido.')
  if (nextDate && !validDate(nextDate)) throw new Error('Inserisci una data valida.')

  const dateSyncGroups = new Set<string>()
  if (nextDate) {
    for (const m of ledger.movements) {
      if (selected.has(m.id) && m.transferGroup) dateSyncGroups.add(m.transferGroup)
    }
  }

  const updated = ledger.movements.map(m => {
    const isSelected = selected.has(m.id)
    const syncDate = Boolean(nextDate && m.transferGroup && dateSyncGroups.has(m.transferGroup))
    if (!isSelected && !syncDate) return m
    return {
      ...m,
      ...(isSelected && nextAccount ? { account: nextAccount } : {}),
      ...(nextDate ? { date: nextDate } : {}),
    }
  })

  // Guard against creating a self-transfer where both legs share the same account
  if (nextAccount) {
    const byGroup = new Map<string, Movement[]>()
    for (const m of updated) {
      if (!m.transferGroup) continue
      const legs = byGroup.get(m.transferGroup) ?? []
      legs.push(m)
      byGroup.set(m.transferGroup, legs)
    }
    for (const legs of byGroup.values()) {
      if (legs.length === 2 && legs[0].account === legs[1].account) {
        throw new Error('Impossibile spostare entrambi i lati di un trasferimento collegato sullo stesso conto.')
      }
      if (legs.length === 2 && currencyForAccount(ledger.accounts, legs[0].account) !== currencyForAccount(ledger.accounts, legs[1].account)) {
        throw new Error(CROSS_CURRENCY_TRANSFER_ERROR)
      }
    }
  }

  return { ...ledger, movements: updated }
}

export function tagImportBatch(movements: Movement[], batchId: string = crypto.randomUUID()): Movement[] {
  return movements.map(m => ({ ...m, importBatchId: batchId }))
}

export type ImportBatchSummary = {
  batchId: string
  count: number
  account: string
  fromDate: string
  toDate: string
  totalCents: number
}

export function listImportBatches(movements: Movement[]): ImportBatchSummary[] {
  const map = new Map<string, Movement[]>()
  for (const m of movements) {
    if (!m.importBatchId) continue
    const list = map.get(m.importBatchId) ?? []
    list.push(m)
    map.set(m.importBatchId, list)
  }
  return [...map.entries()].map(([batchId, list]) => {
    const dates = list.map(m => m.date).sort()
    return {
      batchId,
      count: list.length,
      account: list[0].account,
      fromDate: dates[0],
      toDate: dates[dates.length - 1],
      totalCents: list.reduce((sum, m) => sum + m.cents, 0),
    }
  })
}

export function deleteImportBatch(ledger: Ledger, batchId: string): Ledger {
  const remaining = ledger.movements.filter(m => m.importBatchId !== batchId)
  if (remaining.length === ledger.movements.length) throw new Error('Importazione non trovata.')
  return { ...ledger, movements: cleanupOrphanTransfers(remaining) }
}

export function addSpace(ledger: Ledger, input: { name: string; member: string }, id: string = crypto.randomUUID()): Ledger {
  const name = input.name.trim()
  const member = input.member.trim()
  if (!name || !member) throw new Error('Inserisci nome dello spazio e partecipante.')
  const space: Space = { id, name, member, expenses: [] }
  return { ...ledger, spaces: [...ledger.spaces, space] }
}

export function updateSpace(ledger: Ledger, spaceId: string, input: { name: string; member: string }): Ledger {
  const name = input.name.trim()
  const member = input.member.trim()
  if (!name || !member) throw new Error('Inserisci nome dello spazio e partecipante.')
  if (!ledger.spaces.some(s => s.id === spaceId)) throw new Error('Spazio non trovato.')
  return {
    ...ledger,
    spaces: ledger.spaces.map(s => (s.id === spaceId ? { ...s, name, member } : s)),
  }
}

export function deleteSpace(ledger: Ledger, spaceId: string): Ledger {
  if (!ledger.spaces.some(s => s.id === spaceId)) throw new Error('Spazio non trovato.')
  return { ...ledger, spaces: ledger.spaces.filter(s => s.id !== spaceId) }
}

export function addSharedExpense(
  ledger: Ledger,
  spaceId: string,
  input: { label: string; cents: number; payer: SharedExpense['payer'] },
  id: string = crypto.randomUUID(),
): Ledger {
  const label = input.label.trim()
  if (!label || input.cents <= 0) throw new Error('Inserisci descrizione e importo positivo.')
  if (!ledger.spaces.some(s => s.id === spaceId)) throw new Error('Spazio non trovato.')
  return {
    ...ledger,
    spaces: ledger.spaces.map(s =>
      s.id === spaceId ? { ...s, expenses: [...s.expenses, { id, label, cents: input.cents, payer: input.payer }] } : s,
    ),
  }
}

export function updateSharedExpense(
  ledger: Ledger,
  spaceId: string,
  expenseId: string,
  input: { label: string; cents: number; payer: SharedExpense['payer'] },
): Ledger {
  const label = input.label.trim()
  if (!label || input.cents <= 0) throw new Error('Inserisci descrizione e importo positivo.')
  const space = ledger.spaces.find(s => s.id === spaceId)
  if (!space || !space.expenses.some(e => e.id === expenseId)) throw new Error('Spesa condivisa non trovata.')
  return {
    ...ledger,
    spaces: ledger.spaces.map(s =>
      s.id === spaceId
        ? { ...s, expenses: s.expenses.map(e => (e.id === expenseId ? { ...e, label, cents: input.cents, payer: input.payer } : e)) }
        : s,
    ),
  }
}

export function deleteSharedExpense(ledger: Ledger, spaceId: string, expenseId: string): Ledger {
  const space = ledger.spaces.find(s => s.id === spaceId)
  if (!space || !space.expenses.some(e => e.id === expenseId)) throw new Error('Spesa condivisa non trovata.')
  return {
    ...ledger,
    spaces: ledger.spaces.map(s =>
      s.id === spaceId ? { ...s, expenses: s.expenses.filter(e => e.id !== expenseId) } : s,
    ),
  }
}
