import { parseEurCents } from './formatters.ts'
import { accountCurrency, DEFAULT_CURRENCY, normalizeCurrency } from './formatters.ts'
import type {
  Account,
  AccountClassification,
  AccountSubtype,
  FxRateToEur,
  Ledger,
  Movement,
  RecurringSchedule,
  SavingsGoal,
  SharedExpense,
  Space,
} from './ledgerVault.ts'
import { normalizeMovementNotes } from './transactionTags.ts'
import {
  findMovementLink,
  linkedMovementMessage,
  releaseSharedMovements,
  withoutShare,
} from './movementLinks.ts'

export const MAX_HISTORY = 30
export const CROSS_CURRENCY_TRANSFER_ERROR =
  'I trasferimenti tra conti in valute diverse non sono supportati. Registra separatamente uscita ed entrata nelle rispettive valute.'

function currencyForAccount(accounts: readonly Account[], accountId: string): string {
  return accountCurrency(accounts.find((a) => a.id === accountId))
}

type HistorySnapshot = {
  ledger: Ledger
  label: string
}

export type LedgerHistory = {
  past: HistorySnapshot[]
  future: HistorySnapshot[]
}

export const emptyHistory = (): LedgerHistory => ({ past: [], future: [] })

export function pushHistory(
  history: LedgerHistory,
  previousLedger: Ledger,
  label: string,
): LedgerHistory {
  const past = [...history.past, { ledger: previousLedger, label }].slice(-MAX_HISTORY)
  return { past, future: [] }
}

/** Applies a change that is not an undoable step (such as preferences) to every saved snapshot, so undo and redo keep it. */
export function updateHistorySnapshots(
  history: LedgerHistory,
  updater: (ledger: Ledger) => Ledger,
): LedgerHistory {
  const apply = (snapshot: HistorySnapshot) => ({ ...snapshot, ledger: updater(snapshot.ledger) })
  return { past: history.past.map(apply), future: history.future.map(apply) }
}

export function popUndo(
  history: LedgerHistory,
  currentLedger: Ledger,
): { target: HistorySnapshot; history: LedgerHistory } | null {
  if (history.past.length === 0) return null
  const target = history.past[history.past.length - 1]
  const past = history.past.slice(0, -1)
  const future = [...history.future, { ledger: currentLedger, label: target.label }].slice(
    -MAX_HISTORY,
  )
  return { target, history: { past, future } }
}

export function popRedo(
  history: LedgerHistory,
  currentLedger: Ledger,
): { target: HistorySnapshot; history: LedgerHistory } | null {
  if (history.future.length === 0) return null
  const target = history.future[history.future.length - 1]
  const future = history.future.slice(0, -1)
  const past = [...history.past, { ledger: currentLedger, label: target.label }].slice(-MAX_HISTORY)
  return { target, history: { past, future } }
}

export function parseCents(value: string): number {
  const cents = parseEurCents(value.trim())
  if (Number.isNaN(cents)) {
    throw new Error('Inserisci un importo con al massimo due decimali.')
  }
  return cents
}

export function formatCentsInput(cents: number): string {
  const abs = Math.abs(cents)
  const sign = cents < 0 ? '-' : ''
  const units = Math.floor(abs / 100)
  const remainder = abs % 100
  return remainder === 0
    ? `${sign}${units}`
    : `${sign}${units}.${String(remainder).padStart(2, '0')}`
}

export function findTransferPair(movements: Movement[], movement: Movement): Movement | undefined {
  if (!movement.transferGroup) return undefined
  return movements.find((m) => m.id !== movement.id && m.transferGroup === movement.transferGroup)
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(value)
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value
}

// Banks book the two sides of a transfer a few days apart at most.
const TRANSFER_MAX_DAYS = 3

function daysApart(a: string, b: string): number {
  return Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000
}

export function isOppositeLeg(
  candidate: Movement,
  account: string,
  cents: number,
  date: string,
): boolean {
  return (
    candidate.account !== account &&
    !candidate.transferGroup &&
    candidate.cents === -cents &&
    daysApart(candidate.date, date) <= TRANSFER_MAX_DAYS
  )
}

// Rows on the target account that could be the other side, the ones already marked as transfers first.
export function oppositeLegs(
  movements: Movement[],
  movement: { id: string; account: string; cents: number; date: string },
  target?: string,
): Movement[] {
  return movements
    .filter(
      (m) =>
        m.id !== movement.id &&
        m.kind !== 'adjustment' &&
        (!target || m.account === target) &&
        isOppositeLeg(m, movement.account, movement.cents, movement.date),
    )
    .sort(
      (a, b) =>
        Number(b.kind === 'transfer') - Number(a.kind === 'transfer') ||
        daysApart(a.date, movement.date) - daysApart(b.date, movement.date),
    )
}

// Choice for updateMovement: add the other side even if a similar row exists.
export const NEW_TRANSFER_LEG = 'new'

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
      (accounts &&
        currencyForAccount(accounts, legs[0].account) !==
          currencyForAccount(accounts, legs[1].account))
    ) {
      toUnlink.add(group)
    }
  }
  if (toUnlink.size === 0) return movements
  return movements.map((m) =>
    m.transferGroup && toUnlink.has(m.transferGroup) ? stripTransferGroup(m) : m,
  )
}

export function addAccount(
  ledger: Ledger,
  input: {
    name: string
    provider: string
    opening: number
    classification?: AccountClassification
    currency?: string
    subtype?: AccountSubtype
  },
  id: string = crypto.randomUUID(),
): Ledger {
  const name = input.name.trim()
  const provider = input.provider.trim()
  if (!name) throw new Error('Inserisci un nome.')
  const currency = normalizeCurrency(input.currency)
  const account: Account = {
    id,
    name,
    provider: provider || 'Altro',
    opening: input.opening,
    currency,
    ...(input.classification ? { classification: input.classification } : {}),
    ...(input.subtype ? { subtype: input.subtype } : {}),
  }
  return { ...ledger, accounts: [...ledger.accounts, account] }
}

export type AccountCurrencyChange = {
  from: string
  to: string
  openingCents: number
  movementCount: number
  scheduleCount: number
}

/**
 * What keeps its figures when an account changes currency: nothing is converted, so 100 EUR become 100 USD.
 * Undefined when there is nothing to misread. Throws when the change is not possible.
 */
export function accountCurrencyChange(
  ledger: Ledger,
  accountId: string,
  currency: string,
): AccountCurrencyChange | undefined {
  const account = ledger.accounts.find((a) => a.id === accountId)
  if (!account) throw new Error('Conto non trovato.')
  const from = accountCurrency(account)
  const to = normalizeCurrency(currency)
  if (to === from) return undefined
  const movements = ledger.movements.filter((m) => m.account === accountId)
  const hasCrossCurrencyTransfer = movements.some((m) => {
    if (!m.transferGroup) return false
    const pair = findTransferPair(ledger.movements, m)
    return Boolean(pair && currencyForAccount(ledger.accounts, pair.account) !== to)
  })
  if (hasCrossCurrencyTransfer) {
    throw new Error(
      'Impossibile cambiare la valuta di un conto con trasferimenti collegati in un’altra valuta. Scollega prima i trasferimenti.',
    )
  }
  const scheduleCount = (ledger.recurringSchedules ?? []).filter(
    (s) => s.scope === 'personal' && s.account === accountId,
  ).length
  if (!account.opening && !movements.length && !scheduleCount) return undefined
  return {
    from,
    to,
    openingCents: account.opening,
    movementCount: movements.length,
    scheduleCount,
  }
}

export function updateAccount(
  ledger: Ledger,
  accountId: string,
  input: {
    name: string
    provider: string
    opening: number
    classification?: AccountClassification
    currency?: string
    subtype?: AccountSubtype
  },
): Ledger {
  const name = input.name.trim()
  const provider = input.provider.trim()
  if (!name) throw new Error('Inserisci un nome.')
  const existing = ledger.accounts.find((a) => a.id === accountId)
  if (!existing) throw new Error('Conto non trovato.')
  const nextCurrency =
    input.currency !== undefined ? normalizeCurrency(input.currency) : accountCurrency(existing)
  accountCurrencyChange(ledger, accountId, nextCurrency)
  return {
    ...ledger,
    accounts: ledger.accounts.map((a) =>
      a.id === accountId
        ? {
            ...a,
            name,
            provider: provider || a.provider,
            opening: input.opening,
            ...(input.classification !== undefined ? { classification: input.classification } : {}),
            ...(input.subtype !== undefined ? { subtype: input.subtype } : {}),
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
  if (!ledger.accounts.some((a) => a.id === accountId)) throw new Error('Conto non trovato.')
  const referencing = ledger.movements.filter((m) => m.account === accountId)
  const schedules = ledger.recurringSchedules ?? []
  const referencingSchedules = schedules.filter(
    (s) => s.scope === 'personal' && (s.account === accountId || s.targetAccount === accountId),
  )
  if ((referencing.length > 0 || referencingSchedules.length > 0) && options.mode === 'empty') {
    if (referencing.length > 0 && referencingSchedules.length > 0) {
      throw new Error(
        'Questo conto contiene movimenti e ricorrenze collegate. Spostali su un altro conto o conferma l’eliminazione a cascata.',
      )
    }
    if (referencingSchedules.length > 0) {
      throw new Error(
        'Questo conto ha ricorrenze collegate. Spostale su un altro conto o conferma l’eliminazione a cascata.',
      )
    }
    throw new Error(
      'Questo conto contiene movimenti. Spostali su un altro conto o conferma l’eliminazione a cascata.',
    )
  }
  const remainingAccounts = ledger.accounts.filter((a) => a.id !== accountId)
  if (options.mode === 'reassign' && (referencing.length > 0 || referencingSchedules.length > 0)) {
    const target = options.targetAccountId
    if (!target || target === accountId || !remainingAccounts.some((a) => a.id === target)) {
      throw new Error('Scegli un altro conto valido su cui spostare i movimenti.')
    }
    if (
      currencyForAccount(ledger.accounts, target) !== currencyForAccount(ledger.accounts, accountId)
    ) {
      throw new Error('Scegli un conto nella stessa valuta: gli importi non vengono convertiti.')
    }
    const closing = ledger.accounts.find((a) => a.id === accountId)
    // The opening balance is money too: without it the total would change with the move.
    const accountsAfterMove = remainingAccounts.map((a) =>
      a.id === target ? { ...a, opening: a.opening + (closing?.opening ?? 0) } : a,
    )
    const reassigned = ledger.movements.map((m) =>
      m.account === accountId ? { ...m, account: target } : m,
    )
    const reassignedSchedules: RecurringSchedule[] | undefined =
      ledger.recurringSchedules !== undefined
        ? schedules.flatMap<RecurringSchedule>((s) => {
            if (s.scope !== 'personal') return [s]
            if (s.account !== accountId && s.targetAccount !== accountId) return [s]
            const nextAccount = s.account === accountId ? target : s.account
            const nextTarget = s.targetAccount === accountId ? target : s.targetAccount
            if (s.kind === 'transfer' && nextTarget === nextAccount) return []
            return [
              {
                ...s,
                account: nextAccount,
                ...(s.targetAccount !== undefined ? { targetAccount: nextTarget } : {}),
              },
            ]
          })
        : undefined
    const moved = new Set(referencing.map((m) => m.id))
    const follow = <T extends { linkedMovementId?: string }>(entry: T): T =>
      entry.linkedMovementId && moved.has(entry.linkedMovementId)
        ? { ...entry, linkedAccountId: target }
        : entry
    const spaces = ledger.spaces.map((s) => ({
      ...s,
      expenses: s.expenses.map(follow),
      ...(s.settlements && { settlements: s.settlements.map(follow) }),
    }))
    return {
      ...ledger,
      accounts: accountsAfterMove,
      movements: cleanupOrphanTransfers(reassigned, accountsAfterMove),
      spaces,
      ...(reassignedSchedules !== undefined ? { recurringSchedules: reassignedSchedules } : {}),
    }
  }
  if (options.mode === 'cascade') {
    const kept = ledger.movements.filter((m) => m.account !== accountId)
    const keptSchedules =
      ledger.recurringSchedules !== undefined
        ? schedules.filter(
            (s) =>
              !(
                s.scope === 'personal' &&
                (s.account === accountId || s.targetAccount === accountId)
              ),
          )
        : undefined
    return {
      ...ledger,
      accounts: remainingAccounts,
      movements: cleanupOrphanTransfers(kept),
      ...(keptSchedules !== undefined ? { recurringSchedules: keptSchedules } : {}),
    }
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
    notes?: string
  },
  ids?: { primary?: string; paired?: string; transferGroup?: string },
): Ledger {
  const label = input.label.trim()
  if (!label || input.amount <= 0) throw new Error('Inserisci descrizione e importo positivo.')
  if (!validDate(input.date)) throw new Error('Inserisci una data valida.')
  if (!ledger.accounts.some((a) => a.id === input.account)) throw new Error('Conto non valido.')
  const notes = normalizeMovementNotes(input.notes)
  const primaryId = ids?.primary ?? crypto.randomUUID()
  if (input.kind === 'transfer') {
    const target = input.targetAccount ?? ''
    if (!target || target === input.account || !ledger.accounts.some((a) => a.id === target)) {
      throw new Error('Scegli un conto di destinazione diverso.')
    }
    if (
      currencyForAccount(ledger.accounts, input.account) !==
      currencyForAccount(ledger.accounts, target)
    ) {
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
      ...(notes ? { notes } : {}),
      transferGroup,
    }
    const incoming: Movement = {
      id: pairedId,
      account: target,
      date: input.date,
      label,
      kind: 'transfer',
      cents: input.amount,
      ...(notes ? { notes } : {}),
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
    ...(notes ? { notes } : {}),
  }
  return { ...ledger, movements: [...ledger.movements, movement] }
}

function withResolvedNotes(
  movement: Movement,
  inputNotes: string | undefined,
  normalizedNotes: string | undefined,
): Movement {
  if (inputNotes === undefined) return movement
  if (normalizedNotes) return { ...movement, notes: normalizedNotes }
  const { notes: _removed, ...rest } = movement
  return rest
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
    categoryId?: string
    otherLeg?: string
    notes?: string
  },
  ids?: { paired?: string; transferGroup?: string },
): Ledger {
  const existing = ledger.movements.find((m) => m.id === movementId)
  if (!existing) throw new Error('Movimento non trovato.')
  const label = input.label.trim()
  const pair = findTransferPair(ledger.movements, existing)
  const link =
    findMovementLink(ledger, existing.id) ??
    (pair && existing.transferGroup ? findMovementLink(ledger, pair.id) : undefined)

  // Linked movements: amount, account and kind belong to the shared space; only text and date change here.
  if (link) {
    if (!label) throw new Error('Inserisci una descrizione.')
    if (!validDate(input.date)) throw new Error('Inserisci una data valida.')
    const legs = pair && existing.transferGroup ? [existing, pair] : [existing]
    const source = legs.length === 2 && existing.cents >= 0 ? legs[1] : existing
    const destination = legs.length === 2 ? legs.find((m) => m !== source) : undefined
    const changed =
      input.amount !== Math.abs(existing.cents) ||
      input.account !== source.account ||
      input.kind !== existing.kind ||
      (input.targetAccount !== undefined && input.targetAccount !== destination?.account)
    if (changed) throw new Error(linkedMovementMessage(link))
    return {
      ...ledger,
      movements: ledger.movements.map((m) => {
        if (!legs.some((leg) => leg.id === m.id)) return m
        const next: Movement = { ...m, date: input.date, label }
        if (m.id !== existing.id) return next
        if ('categoryId' in input) {
          if (input.categoryId) next.categoryId = input.categoryId
          else delete next.categoryId
        }
        return withResolvedNotes(next, input.notes, normalizeMovementNotes(input.notes))
      }),
    }
  }

  // A movement saved at 0.00 stays editable as long as its amount is not touched.
  const keepsZero = input.amount === 0 && existing.cents === 0
  if (!label || (input.amount <= 0 && !keepsZero))
    throw new Error('Inserisci descrizione e importo positivo.')
  if (!validDate(input.date)) throw new Error('Inserisci una data valida.')
  if (!ledger.accounts.some((a) => a.id === input.account)) throw new Error('Conto non valido.')
  const normalizedNotes = normalizeMovementNotes(input.notes)

  if (pair && existing.transferGroup) {
    if (input.kind !== 'transfer') {
      return {
        ...ledger,
        movements: ledger.movements.map((m) => {
          if (m.id === movementId) {
            return {
              ...stripTransferGroup(m),
              account: input.account,
              date: input.date,
              label,
              kind: input.kind,
              cents: input.kind === 'income' ? input.amount : -input.amount,
              ...(input.categoryId ? { categoryId: input.categoryId } : {}),
            }
          }
          if (m.transferGroup === existing.transferGroup) {
            return stripTransferGroup(m)
          }
          return m
        }),
      }
    }
    const target = input.targetAccount ?? (existing.cents < 0 ? pair.account : existing.account)
    const source = input.account
    if (!target || target === source || !ledger.accounts.some((a) => a.id === target)) {
      throw new Error('Scegli due conti diversi per il trasferimento.')
    }
    if (
      currencyForAccount(ledger.accounts, source) !== currencyForAccount(ledger.accounts, target)
    ) {
      throw new Error(CROSS_CURRENCY_TRANSFER_ERROR)
    }
    const outLegId = existing.cents < 0 ? existing.id : pair.id
    const inLegId = existing.cents < 0 ? pair.id : existing.id
    // Each bank keeps its own date and text: change the other side only where the two were the same.
    const dateAndLabel = (m: Movement) => ({
      date: m.id === existing.id || m.date === existing.date ? input.date : m.date,
      label: m.id === existing.id || m.label === existing.label ? label : m.label,
    })
    return {
      ...ledger,
      movements: ledger.movements.map((m) => {
        if (m.id === outLegId) {
          return withResolvedNotes(
            { ...m, account: source, ...dateAndLabel(m), kind: 'transfer', cents: -input.amount },
            input.notes,
            normalizedNotes,
          )
        }
        if (m.id === inLegId) {
          return withResolvedNotes(
            { ...m, account: target, ...dateAndLabel(m), kind: 'transfer', cents: input.amount },
            input.notes,
            normalizedNotes,
          )
        }
        return m
      }),
    }
  }

  if (input.kind === 'transfer') {
    const target = (input.targetAccount ?? '').trim()
    const { categoryId: _removedCategory, ...existingWithoutCategory } = existing
    if (target) {
      if (target === input.account || !ledger.accounts.some((a) => a.id === target)) {
        throw new Error('Scegli un conto di destinazione diverso.')
      }
      if (
        currencyForAccount(ledger.accounts, input.account) !==
        currencyForAccount(ledger.accounts, target)
      ) {
        throw new Error(CROSS_CURRENCY_TRANSFER_ERROR)
      }
      const transferGroup = ids?.transferGroup ?? crypto.randomUUID()
      // The edited row keeps its direction: money that came in stays incoming.
      const cents = existing.cents > 0 ? input.amount : -input.amount
      const updated: Movement = withResolvedNotes(
        {
          ...existingWithoutCategory,
          account: input.account,
          date: input.date,
          label,
          kind: 'transfer',
          cents,
          transferGroup,
        },
        input.notes,
        normalizedNotes,
      )
      const effectivePairedNotes = input.notes !== undefined ? normalizedNotes : existing.notes
      const movements = ledger.movements.map((m) => (m.id === movementId ? updated : m))
      // The other side may already be recorded: link it instead of adding a second one.
      const candidates = oppositeLegs(ledger.movements, updated, target)
      let opposite: Movement | undefined
      if (input.otherLeg && input.otherLeg !== NEW_TRANSFER_LEG) {
        opposite = candidates.find((m) => m.id === input.otherLeg)
        if (!opposite)
          throw new Error(
            'La riga scelta non corrisponde a conto, importo e data del trasferimento.',
          )
      } else if (!input.otherLeg && candidates.length > 0) {
        // Same amount and close dates do not make an income or an expense a transfer: only the user knows.
        if (candidates[0].kind !== 'transfer') {
          throw new Error(
            `Sull’altro conto c’è già «${candidates[0].label}» del ${candidates[0].date} con lo stesso importo. In «Riga sull’altro conto» indica se è lo stesso trasferimento.`,
          )
        }
        opposite = candidates[0]
      }
      if (opposite) {
        return {
          ...ledger,
          movements: movements.map((m) =>
            m.id === opposite.id ? { ...m, kind: 'transfer', transferGroup } : m,
          ),
        }
      }
      const paired: Movement = {
        id: ids?.paired ?? crypto.randomUUID(),
        account: target,
        date: input.date,
        label,
        kind: 'transfer',
        cents: -cents,
        ...(effectivePairedNotes ? { notes: effectivePairedNotes } : {}),
        transferGroup,
      }
      return { ...ledger, movements: [...movements, paired] }
    }
    if (existing.kind !== 'transfer') {
      throw new Error('Scegli un conto di destinazione diverso.')
    }
    // Legacy unlinked transfer edited without specifying a destination preserves its original sign
    return {
      ...ledger,
      movements: ledger.movements.map((m) =>
        m.id === movementId
          ? withResolvedNotes(
              {
                ...existingWithoutCategory,
                account: input.account,
                date: input.date,
                label,
                kind: 'transfer',
                cents: existing.cents < 0 ? -input.amount : input.amount,
              },
              input.notes,
              normalizedNotes,
            )
          : m,
      ),
    }
  }

  return {
    ...ledger,
    movements: ledger.movements.map((m) => {
      if (m.id !== movementId) return m
      const next: Movement = {
        // Without a link there is no shared quota: a leftover one is dropped when the movement is saved.
        ...withoutShare(m),
        account: input.account,
        date: input.date,
        label,
        kind: input.kind,
        cents:
          (input.kind === 'income' || (input.kind === 'adjustment' && existing.cents >= 0)
            ? input.amount
            : -input.amount) || 0,
      }
      if ('categoryId' in input) {
        if (input.categoryId) next.categoryId = input.categoryId
        else delete next.categoryId
      }
      return withResolvedNotes(next, input.notes, normalizedNotes)
    }),
  }
}

export function deleteMovement(ledger: Ledger, movementId: string): Ledger {
  const target = ledger.movements.find((m) => m.id === movementId)
  if (!target) throw new Error('Movimento non trovato.')
  if (target.transferGroup) {
    return {
      ...ledger,
      movements: ledger.movements.filter((m) => m.transferGroup !== target.transferGroup),
    }
  }
  return { ...ledger, movements: ledger.movements.filter((m) => m.id !== movementId) }
}

export function canLinkAsTransfer(movements: Movement[], selectedIds: string[]): boolean {
  if (selectedIds.length !== 2) return false
  const [a, b] = selectedIds.map((id) => movements.find((m) => m.id === id))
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
  const a = ledger.movements.find((m) => m.id === idA)
  const b = ledger.movements.find((m) => m.id === idB)
  if (!a || !b || a.id === b.id) throw new Error('Seleziona due movimenti distinti.')
  if (a.transferGroup || b.transferGroup)
    throw new Error('Uno dei movimenti è già collegato a un trasferimento.')
  const link = findMovementLink(ledger, a.id) ?? findMovementLink(ledger, b.id)
  if (link) throw new Error(linkedMovementMessage(link))
  if (a.account === b.account)
    throw new Error('I due movimenti devono appartenere a conti diversi.')
  if (
    currencyForAccount(ledger.accounts, a.account) !==
    currencyForAccount(ledger.accounts, b.account)
  ) {
    throw new Error(CROSS_CURRENCY_TRANSFER_ERROR)
  }
  if (!((a.cents < 0 && b.cents > 0) || (a.cents > 0 && b.cents < 0))) {
    throw new Error('I due movimenti devono avere segno opposto.')
  }
  return {
    ...ledger,
    movements: ledger.movements.map((m) => {
      if (m.id !== idA && m.id !== idB) return m
      const { categoryId: _removedCategory, ...rest } = m
      return { ...rest, kind: 'transfer', transferGroup }
    }),
  }
}

export function unlinkTransfer(ledger: Ledger, transferGroup: string): Ledger {
  if (!ledger.movements.some((m) => m.transferGroup === transferGroup)) {
    throw new Error('Trasferimento collegato non trovato.')
  }
  return {
    ...ledger,
    movements: ledger.movements.map((m) =>
      m.transferGroup === transferGroup ? stripTransferGroup(m) : m,
    ),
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
      (m) => !selected.has(m.id) && (!m.transferGroup || !linkedGroups.has(m.transferGroup)),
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
  if (!nextAccount && !nextDate)
    throw new Error('Scegli almeno un campo da aggiornare (conto o data).')
  if (nextAccount && !ledger.accounts.some((a) => a.id === nextAccount))
    throw new Error('Conto non valido.')
  if (nextDate && !validDate(nextDate)) throw new Error('Inserisci una data valida.')
  if (nextAccount) {
    for (const m of ledger.movements) {
      if (!selected.has(m.id) || m.account === nextAccount) continue
      const link = findMovementLink(ledger, m.id)
      if (link) throw new Error(linkedMovementMessage(link))
    }
  }

  const dateSyncGroups = new Set<string>()
  if (nextDate) {
    for (const m of ledger.movements) {
      if (selected.has(m.id) && m.transferGroup) dateSyncGroups.add(m.transferGroup)
    }
  }

  const updated = ledger.movements.map((m) => {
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
        throw new Error(
          'Impossibile spostare entrambi i lati di un trasferimento collegato sullo stesso conto.',
        )
      }
      if (
        legs.length === 2 &&
        currencyForAccount(ledger.accounts, legs[0].account) !==
          currencyForAccount(ledger.accounts, legs[1].account)
      ) {
        throw new Error(CROSS_CURRENCY_TRANSFER_ERROR)
      }
    }
  }

  return { ...ledger, movements: updated }
}

export function addSpace(
  ledger: Ledger,
  input: { name: string; member: string },
  id: string = crypto.randomUUID(),
): Ledger {
  const name = input.name.trim()
  const member = input.member.trim()
  if (!name || !member) throw new Error('Inserisci nome dello spazio e partecipante.')
  const space: Space = { id, name, member, expenses: [] }
  return { ...ledger, spaces: [...ledger.spaces, space] }
}

export function updateSpace(
  ledger: Ledger,
  spaceId: string,
  input: { name: string; member: string },
): Ledger {
  const name = input.name.trim()
  const member = input.member.trim()
  if (!name || !member) throw new Error('Inserisci nome dello spazio e partecipante.')
  if (!ledger.spaces.some((s) => s.id === spaceId)) throw new Error('Spazio non trovato.')
  return {
    ...ledger,
    spaces: ledger.spaces.map((s) => (s.id === spaceId ? { ...s, name, member } : s)),
  }
}

export function deleteSpace(ledger: Ledger, spaceId: string): Ledger {
  const space = ledger.spaces.find((s) => s.id === spaceId)
  if (!space) throw new Error('Spazio non trovato.')
  const recurringSchedules =
    ledger.recurringSchedules !== undefined
      ? ledger.recurringSchedules.filter((s) => !(s.scope === 'shared' && s.spaceId === spaceId))
      : undefined
  const linked = new Set(
    [...space.expenses, ...(space.settlements ?? [])].flatMap((e) => e.linkedMovementId ?? []),
  )
  return {
    ...ledger,
    movements: releaseSharedMovements(ledger.movements, linked),
    spaces: ledger.spaces.filter((s) => s.id !== spaceId),
    ...(recurringSchedules !== undefined ? { recurringSchedules } : {}),
  }
}

export function addSharedExpense(
  ledger: Ledger,
  spaceId: string,
  input: { label: string; cents: number; payer: SharedExpense['payer'] },
  id: string = crypto.randomUUID(),
): Ledger {
  const label = input.label.trim()
  if (!label || input.cents <= 0) throw new Error('Inserisci descrizione e importo positivo.')
  if (!ledger.spaces.some((s) => s.id === spaceId)) throw new Error('Spazio non trovato.')
  return {
    ...ledger,
    spaces: ledger.spaces.map((s) =>
      s.id === spaceId
        ? { ...s, expenses: [...s.expenses, { id, label, cents: input.cents, payer: input.payer }] }
        : s,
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
  const space = ledger.spaces.find((s) => s.id === spaceId)
  if (!space || !space.expenses.some((e) => e.id === expenseId))
    throw new Error('Spesa condivisa non trovata.')
  return {
    ...ledger,
    spaces: ledger.spaces.map((s) =>
      s.id === spaceId
        ? {
            ...s,
            expenses: s.expenses.map((e) =>
              e.id === expenseId ? { ...e, label, cents: input.cents, payer: input.payer } : e,
            ),
          }
        : s,
    ),
  }
}

export function deleteSharedExpense(ledger: Ledger, spaceId: string, expenseId: string): Ledger {
  const space = ledger.spaces.find((s) => s.id === spaceId)
  if (!space || !space.expenses.some((e) => e.id === expenseId))
    throw new Error('Spesa condivisa non trovata.')
  return {
    ...ledger,
    spaces: ledger.spaces.map((s) =>
      s.id === spaceId ? { ...s, expenses: s.expenses.filter((e) => e.id !== expenseId) } : s,
    ),
  }
}

// An undo can remove the goal while its form is open: saving then puts it back instead of losing the edit.
export function saveGoal(ledger: Ledger, goal: SavingsGoal): Ledger {
  const goals = ledger.goals ?? []
  return {
    ...ledger,
    goals: goals.some((item) => item.id === goal.id)
      ? goals.map((item) => (item.id === goal.id ? goal : item))
      : [...goals, goal],
  }
}
