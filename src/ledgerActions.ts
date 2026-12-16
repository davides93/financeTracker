import type { Ledger, Movement, SharedExpense } from './ledgerVault'

export function localToday(now: Date = new Date()): string {
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function parseCents(value: string): number {
  const normalized = value.replace(',', '.')
  if (!/^-?\d{1,9}(\.\d{1,2})?$/.test(normalized)) {
    throw new Error('Inserisci un importo con al massimo due decimali.')
  }
  return Math.round(Number(normalized) * 100)
}

export function formatAmountInput(cents: number): string {
  return (cents / 100).toFixed(2).replace('.', ',')
}

export function spaceNetCents(expenses: SharedExpense[]): number {
  const halfCents = expenses
    .filter(expense => !expense.settledAt && expense.kind !== 'settlement')
    .reduce((sum, expense) => sum + (expense.payer === 'me' ? expense.cents : -expense.cents), 0)
  return Math.sign(halfCents) * Math.round(Math.abs(halfCents) / 2)
}

export function updateAccount(
  current: Ledger,
  id: string,
  input: { name: string; provider: string; opening: number },
): Ledger {
  if (!input.name) throw new Error('Inserisci un nome.')
  return {
    ...current,
    accounts: current.accounts.map(account =>
      account.id === id
        ? { ...account, name: input.name, provider: input.provider, opening: input.opening }
        : account,
    ),
  }
}

export function deleteAccount(current: Ledger, id: string): Ledger {
  const removedTransferGroups = new Set(
    current.movements
      .filter(movement => movement.account === id && movement.transferGroupId)
      .map(movement => movement.transferGroupId as string),
  )
  return {
    ...current,
    accounts: current.accounts.filter(account => account.id !== id),
    movements: current.movements
      .filter(movement => movement.account !== id)
      .map(movement =>
        movement.transferGroupId && removedTransferGroups.has(movement.transferGroupId)
          ? { ...movement, transferGroupId: undefined }
          : movement,
      ),
  }
}

export function addManualMovement(
  current: Ledger,
  input: {
    account: string
    target?: string
    date: string
    label: string
    kind: Movement['kind']
    amount: number
  },
  makeId: () => string = () => crypto.randomUUID(),
): Ledger {
  if (!input.label || input.amount <= 0) {
    throw new Error('Inserisci descrizione e importo positivo.')
  }
  if (!input.date) {
    throw new Error('Inserisci una data valida.')
  }
  if (input.kind === 'transfer') {
    if (!input.target || input.target === input.account) {
      throw new Error('Scegli un conto di destinazione diverso.')
    }
    const transferGroupId = makeId()
    const debit: Movement = {
      id: makeId(),
      account: input.account,
      date: input.date,
      label: input.label,
      kind: 'transfer',
      cents: -input.amount,
      transferGroupId,
    }
    const credit: Movement = {
      id: makeId(),
      account: input.target,
      date: input.date,
      label: input.label,
      kind: 'transfer',
      cents: input.amount,
      transferGroupId,
    }
    return { ...current, movements: [...current.movements, debit, credit] }
  }
  const movement: Movement = {
    id: makeId(),
    account: input.account,
    date: input.date,
    label: input.label,
    kind: input.kind,
    cents: input.kind === 'income' ? input.amount : -input.amount,
  }
  return { ...current, movements: [...current.movements, movement] }
}

export function findTransferPair(movements: Movement[], movement: Movement): { debit?: Movement; credit?: Movement } {
  if (!movement.transferGroupId) return {}
  const legs = movements.filter(item => item.transferGroupId === movement.transferGroupId)
  if (legs.length < 2) return {}
  const debit = legs.find(item => item.cents < 0) ?? legs[0]
  const credit = legs.find(item => item.id !== debit.id)
  return { debit, credit }
}

export function updateMovement(
  current: Ledger,
  id: string,
  input: {
    account: string
    target?: string
    date: string
    label: string
    kind: Movement['kind']
    amount: number
  },
  makeId: () => string = () => crypto.randomUUID(),
): Ledger {
  if (!input.label || input.amount <= 0) {
    throw new Error('Inserisci descrizione e importo positivo.')
  }
  if (!input.date) {
    throw new Error('Inserisci una data valida.')
  }
  const existing = current.movements.find(item => item.id === id)
  if (!existing) return current
  const pair = findTransferPair(current.movements, existing)

  if (input.kind === 'transfer') {
    if (!input.target || input.target === input.account) {
      throw new Error('Scegli un conto di destinazione diverso.')
    }
    if (pair.debit && pair.credit) {
      return {
        ...current,
        movements: current.movements.map(item => {
          if (item.id === pair.debit!.id) {
            return { ...item, account: input.account, date: input.date, label: input.label, kind: 'transfer', cents: -input.amount }
          }
          if (item.id === pair.credit!.id) {
            return { ...item, account: input.target!, date: input.date, label: input.label, kind: 'transfer', cents: input.amount }
          }
          return item
        }),
      }
    }
    const transferGroupId = existing.transferGroupId ?? makeId()
    const debit: Movement = {
      ...existing,
      account: input.account,
      date: input.date,
      label: input.label,
      kind: 'transfer',
      cents: -input.amount,
      transferGroupId,
    }
    const credit: Movement = {
      id: makeId(),
      account: input.target,
      date: input.date,
      label: input.label,
      kind: 'transfer',
      cents: input.amount,
      transferGroupId,
    }
    return {
      ...current,
      movements: current.movements.flatMap(item => (item.id === id ? [debit, credit] : [item])),
    }
  }

  const nextCents = input.kind === 'income' ? input.amount : -input.amount
  if (pair.debit && pair.credit) {
    const keepId = pair.debit.id
    const dropId = pair.credit.id
    return {
      ...current,
      movements: current.movements
        .filter(item => item.id !== dropId)
        .map(item =>
          item.id === keepId
            ? { ...item, account: input.account, date: input.date, label: input.label, kind: input.kind, cents: nextCents, transferGroupId: undefined }
            : item,
        ),
    }
  }

  return {
    ...current,
    movements: current.movements.map(item =>
      item.id === id
        ? { ...item, account: input.account, date: input.date, label: input.label, kind: input.kind, cents: nextCents, transferGroupId: undefined }
        : item,
    ),
  }
}

export function deleteMovement(current: Ledger, id: string): Ledger {
  const existing = current.movements.find(item => item.id === id)
  if (!existing) return current
  if (existing.transferGroupId) {
    return {
      ...current,
      movements: current.movements.filter(item => item.transferGroupId !== existing.transferGroupId),
    }
  }
  return {
    ...current,
    movements: current.movements.filter(item => item.id !== id),
  }
}

export function commitImportBatch(
  current: Ledger,
  imported: Movement[],
  batchId: string = crypto.randomUUID(),
): Ledger {
  const tagged = imported.map(movement => ({ ...movement, importBatchId: batchId }))
  return { ...current, movements: [...current.movements, ...tagged] }
}

export function latestImportBatchId(current: Ledger): string | undefined {
  for (let i = current.movements.length - 1; i >= 0; i--) {
    const batchId = current.movements[i].importBatchId
    if (batchId) return batchId
  }
  return undefined
}

export function undoLastImportBatch(current: Ledger): { ledger: Ledger; removedCount: number } {
  const batchId = latestImportBatchId(current)
  if (!batchId) return { ledger: current, removedCount: 0 }
  const nextMovements = current.movements.filter(movement => movement.importBatchId !== batchId)
  return {
    ledger: { ...current, movements: nextMovements },
    removedCount: current.movements.length - nextMovements.length,
  }
}

export function updateSpace(
  current: Ledger,
  spaceId: string,
  input: { name: string; member: string },
): Ledger {
  if (!input.name || !input.member) {
    throw new Error('Inserisci nome dello spazio e partecipante.')
  }
  return {
    ...current,
    spaces: current.spaces.map(space =>
      space.id === spaceId ? { ...space, name: input.name, member: input.member } : space,
    ),
  }
}

export function deleteSpace(current: Ledger, spaceId: string): Ledger {
  return {
    ...current,
    spaces: current.spaces.filter(space => space.id !== spaceId),
  }
}

export function updateSharedExpense(
  current: Ledger,
  spaceId: string,
  expenseId: string,
  input: { label: string; cents: number; payer: 'me' | 'other' },
): Ledger {
  if (!input.label || input.cents <= 0) {
    throw new Error('Inserisci descrizione e importo positivo.')
  }
  return {
    ...current,
    spaces: current.spaces.map(space =>
      space.id === spaceId
        ? {
            ...space,
            expenses: space.expenses.map(expense =>
              expense.id === expenseId
                ? { ...expense, label: input.label, cents: input.cents, payer: input.payer }
                : expense,
            ),
          }
        : space,
    ),
  }
}

export function deleteSharedExpense(current: Ledger, spaceId: string, expenseId: string): Ledger {
  return {
    ...current,
    spaces: current.spaces.map(space => {
      if (space.id !== spaceId) return space
      const target = space.expenses.find(expense => expense.id === expenseId)
      if (!target) return space
      const remaining = space.expenses.filter(expense => expense.id !== expenseId)
      if (target.kind === 'settlement' && target.settledAt) {
        return {
          ...space,
          expenses: remaining.map(expense =>
            expense.settledAt === target.settledAt ? { ...expense, settledAt: undefined } : expense,
          ),
        }
      }
      return { ...space, expenses: remaining }
    }),
  }
}

export function settleSpace(
  current: Ledger,
  spaceId: string,
  timestamp: string = new Date().toISOString(),
  makeId: () => string = () => crypto.randomUUID(),
): Ledger {
  return {
    ...current,
    spaces: current.spaces.map(space => {
      if (space.id !== spaceId) return space
      const net = spaceNetCents(space.expenses)
      if (net === 0) return space
      const settledExpenses = space.expenses.map(expense =>
        !expense.settledAt && expense.kind !== 'settlement'
          ? { ...expense, settledAt: timestamp }
          : expense,
      )
      const settlement: SharedExpense = {
        id: makeId(),
        label: 'Saldo registrato',
        cents: Math.abs(net),
        payer: net > 0 ? 'other' : 'me',
        kind: 'settlement',
        settledAt: timestamp,
      }
      return { ...space, expenses: [...settledExpenses, settlement] }
    }),
  }
}
