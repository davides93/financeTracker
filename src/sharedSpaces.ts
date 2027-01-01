import type {
  ExpenseShare,
  Ledger,
  Movement,
  SharedExpense,
  Space,
  SpaceParticipant,
  SpaceSettlement,
  SplitMode,
} from './ledgerVault.ts'
import { isValidIsoDate } from './formatters.ts'
import { escapeCsvField, formatCsvTextCell } from './ledgerExport.ts'
import { releaseSharedMovements } from './movementLinks.ts'

export const LOCAL_PARTICIPANT_ID = 'me'
export const LOCAL_PARTICIPANT_NAME = 'Io'
export const LEGACY_OTHER_PARTICIPANT_ID = 'other'
export const PERCENTAGE_TOTAL_BPS = 10_000

export type NormalizedSpace = {
  id: string
  name: string
  participants: SpaceParticipant[]
  expenses: SharedExpense[]
  settlements: SpaceSettlement[]
}

export type ParticipantBalance = {
  participantId: string
  name: string
  isLocal: boolean
  cents: number
}

export type SimplifiedTransfer = {
  fromParticipantId: string
  fromName: string
  toParticipantId: string
  toName: string
  cents: number
}

export type SpaceBalanceSummary = {
  balances: ParticipantBalance[]
  myNetCents: number
  simplifiedTransfers: SimplifiedTransfer[]
}

export type SplitResult = { ok: true; splits: ExpenseShare[] } | { ok: false; error: string }

export function todayIsoDate(): string {
  const now = new Date()
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * Migrates any legacy two-person space (with `member: string` and no `participants`/`settlements`)
 * into a normalized multi-member space in memory without losing history.
 */
export function normalizeSpace(space: Space): NormalizedSpace {
  const rawParticipants =
    Array.isArray(space.participants) && space.participants.length > 0
      ? space.participants
      : [
          { id: LOCAL_PARTICIPANT_ID, name: LOCAL_PARTICIPANT_NAME, isLocal: true },
          ...(space.member && space.member.trim()
            ? [{ id: LEGACY_OTHER_PARTICIPANT_ID, name: space.member.trim(), isLocal: false }]
            : []),
        ]

  const seenIds = new Set<string>()
  const participants: SpaceParticipant[] = []
  let hasLocal = false

  for (const p of rawParticipants) {
    const id = p.id === LOCAL_PARTICIPANT_ID || p.isLocal ? LOCAL_PARTICIPANT_ID : p.id
    if (seenIds.has(id)) continue
    seenIds.add(id)
    const isLocal = id === LOCAL_PARTICIPANT_ID
    if (isLocal) hasLocal = true
    participants.push({
      id,
      name: isLocal ? p.name.trim() || LOCAL_PARTICIPANT_NAME : p.name.trim(),
      isLocal,
    })
  }

  if (!hasLocal) {
    participants.unshift({ id: LOCAL_PARTICIPANT_ID, name: LOCAL_PARTICIPANT_NAME, isLocal: true })
    seenIds.add(LOCAL_PARTICIPANT_ID)
  }

  // Ensure every participant referenced by legacy expenses or settlements exists
  const expenses = (space.expenses ?? []).map((expense) => {
    const splitMode: SplitMode = expense.splitMode ?? 'equal'
    const splits = resolveExpenseSplits(expense, participants)
    return {
      ...expense,
      splitMode,
      splits,
    }
  })

  const settlements = Array.isArray(space.settlements) ? space.settlements : []

  return {
    id: space.id,
    name: space.name,
    participants,
    expenses,
    settlements,
  }
}

/**
 * Parses a comma/newline/semicolon-separated list of participant names,
 * trimming whitespace and rejecting duplicates (including the local user 'Io').
 */
export function parseParticipantNames(
  rawInput: string,
): { ok: true; names: string[] } | { ok: false; error: string } {
  const tokens = rawInput
    .split(/[,;\n]+/)
    .map((part) => part.trim())
    .filter(Boolean)

  if (tokens.length === 0) {
    return { ok: false, error: 'Inserisci almeno un partecipante oltre a te.' }
  }

  const seen = new Set<string>([LOCAL_PARTICIPANT_NAME.toLowerCase()])
  const names: string[] = []
  for (const token of tokens) {
    if (token.length > 80) {
      return { ok: false, error: 'Ogni nome partecipante può contenere al massimo 80 caratteri.' }
    }
    const key = token.toLowerCase()
    if (seen.has(key)) {
      return {
        ok: false,
        error:
          key === LOCAL_PARTICIPANT_NAME.toLowerCase()
            ? '«Io» è già incluso automaticamente nello spazio.'
            : `Partecipante duplicato: «${token}».`,
      }
    }
    seen.add(key)
    names.push(token)
  }

  return { ok: true, names }
}

export function createSpace(name: string, otherParticipantNames: string[]): NormalizedSpace {
  const participants: SpaceParticipant[] = [
    { id: LOCAL_PARTICIPANT_ID, name: LOCAL_PARTICIPANT_NAME, isLocal: true },
    ...otherParticipantNames.map((participantName) => ({
      id: crypto.randomUUID(),
      name: participantName.trim(),
      isLocal: false,
    })),
  ]
  return {
    id: crypto.randomUUID(),
    name: name.trim(),
    participants,
    expenses: [],
    settlements: [],
  }
}

export function addSpaceParticipant(
  space: Space,
  rawName: string,
):
  | { ok: true; space: NormalizedSpace; participant: SpaceParticipant }
  | { ok: false; error: string } {
  const trimmed = rawName.trim()
  if (!trimmed) return { ok: false, error: 'Inserisci il nome del partecipante.' }
  if (trimmed.length > 80)
    return { ok: false, error: 'Il nome può contenere al massimo 80 caratteri.' }

  const normalized = normalizeSpace(space)
  const key = trimmed.toLowerCase()
  if (normalized.participants.some((p) => p.name.toLowerCase() === key)) {
    return { ok: false, error: `«${trimmed}» partecipa già a questo spazio.` }
  }

  const participant: SpaceParticipant = {
    id: crypto.randomUUID(),
    name: trimmed,
    isLocal: false,
  }

  return {
    ok: true,
    participant,
    space: {
      ...normalized,
      participants: [...normalized.participants, participant],
    },
  }
}

/**
 * Returns participant IDs in a deterministic circular rotation starting at `payerId`.
 * Rotating from the payer ensures remainder cents are distributed symmetrically
 * across participants with zero systematic bias against the local user.
 */
function rotateFromPayer(participantIds: readonly string[], payerId: string): string[] {
  const idx = participantIds.indexOf(payerId)
  if (idx <= 0) return [...participantIds]
  return [...participantIds.slice(idx), ...participantIds.slice(0, idx)]
}

/**
 * Splits `totalCents` equally across `participantIds` using integer cents only.
 * Remainder cents are distributed deterministically starting from `payerId`
 * in participant order so the sum of shares always equals `totalCents` and
 * alternating payers on identical odd-cent expenses net to 0.
 */
export function calculateEqualSplits(
  totalCents: number,
  participantIds: readonly string[],
  payerId: string,
): SplitResult {
  if (!Number.isInteger(totalCents) || totalCents <= 0) {
    return { ok: false, error: 'Inserisci un importo maggiore di zero.' }
  }
  const uniqueIds = [...new Set(participantIds)]
  if (uniqueIds.length === 0) {
    return { ok: false, error: 'Seleziona almeno un partecipante per la ripartizione.' }
  }

  const count = uniqueIds.length
  const base = Math.floor(totalCents / count)
  const remainder = totalCents % count
  const rotated = rotateFromPayer(uniqueIds, payerId)
  const extraSet = new Set(rotated.slice(0, remainder))

  const splits: ExpenseShare[] = uniqueIds.map((participantId) => ({
    participantId,
    cents: base + (extraSet.has(participantId) ? 1 : 0),
  }))
  return { ok: true, splits }
}

/**
 * Validates exact integer-cent shares against `totalCents`.
 */
export function validateExactSplits(
  totalCents: number,
  shares: readonly { participantId: string; cents: number }[],
): SplitResult {
  if (!Number.isInteger(totalCents) || totalCents <= 0) {
    return { ok: false, error: 'Inserisci un importo maggiore di zero.' }
  }
  if (shares.length === 0) {
    return { ok: false, error: 'Specifica almeno una quota partecipante.' }
  }

  let sum = 0
  const cleaned: ExpenseShare[] = []
  for (const share of shares) {
    if (!Number.isInteger(share.cents) || share.cents < 0) {
      return { ok: false, error: 'Ogni quota esatta deve essere un importo non negativo.' }
    }
    sum += share.cents
    cleaned.push({ participantId: share.participantId, cents: share.cents })
  }

  if (sum !== totalCents) {
    const diff = totalCents - sum
    const absEur = (Math.abs(diff) / 100).toFixed(2).replace('.', ',')
    return {
      ok: false,
      error:
        diff > 0
          ? `Le quote esatte sono inferiori al totale di ${absEur} €.`
          : `Le quote esatte superano il totale di ${absEur} €.`,
    }
  }

  return { ok: true, splits: cleaned }
}

/**
 * Parses a percentage string (up to 2 decimal places, e.g. "33.33" or "33,33") into
 * integer basis points (`100.00%` === `10000`).
 */
export function parsePercentageBps(
  value: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const normalized = value.trim().replace(',', '.')
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(normalized)) {
    return { ok: false, error: 'Inserisci una percentuale valida (massimo due decimali).' }
  }
  const bps = Math.round(Number(normalized) * 100)
  if (bps < 0 || bps > PERCENTAGE_TOTAL_BPS) {
    return { ok: false, error: 'Ogni percentuale deve essere compresa tra 0 e 100.' }
  }
  return { ok: true, value: bps }
}

/**
 * Computes integer-cent shares from integer basis-point percentages (`sum === 10000`)
 * using the largest-remainder (Hamilton) method with deterministic payer-rotated tie-breaking.
 */
export function calculatePercentageSplits(
  totalCents: number,
  percentages: readonly { participantId: string; percentageBps: number }[],
  payerId: string,
): SplitResult {
  if (!Number.isInteger(totalCents) || totalCents <= 0) {
    return { ok: false, error: 'Inserisci un importo maggiore di zero.' }
  }
  if (percentages.length === 0) {
    return { ok: false, error: 'Specifica almeno una percentuale partecipante.' }
  }

  let totalBps = 0
  for (const entry of percentages) {
    if (
      !Number.isInteger(entry.percentageBps) ||
      entry.percentageBps < 0 ||
      entry.percentageBps > PERCENTAGE_TOTAL_BPS
    ) {
      return { ok: false, error: 'Ogni percentuale deve essere compresa tra 0% e 100%.' }
    }
    totalBps += entry.percentageBps
  }

  if (totalBps !== PERCENTAGE_TOTAL_BPS) {
    const diffPct = (Math.abs(PERCENTAGE_TOTAL_BPS - totalBps) / 100).toFixed(2).replace('.', ',')
    return {
      ok: false,
      error:
        totalBps < PERCENTAGE_TOTAL_BPS
          ? `La somma delle percentuali deve essere 100% (mancano ${diffPct}%).`
          : `La somma delle percentuali deve essere 100% (eccesso di ${diffPct}%).`,
    }
  }

  const rotatedOrder = rotateFromPayer(
    percentages.map((p) => p.participantId),
    payerId,
  )
  const tieRank = new Map<string, number>()
  rotatedOrder.forEach((id, index) => tieRank.set(id, index))

  const provisional = percentages.map((entry) => {
    const numerator = totalCents * entry.percentageBps
    const floorCents = Math.floor(numerator / PERCENTAGE_TOTAL_BPS)
    const remainder = numerator % PERCENTAGE_TOTAL_BPS
    return {
      participantId: entry.participantId,
      percentageBps: entry.percentageBps,
      floorCents,
      remainder,
      rank: tieRank.get(entry.participantId) ?? Number.MAX_SAFE_INTEGER,
    }
  })

  const floorSum = provisional.reduce((acc, item) => acc + item.floorCents, 0)
  const leftover = totalCents - floorSum

  const sortedForRemainder = [...provisional].sort((a, b) => {
    if (b.remainder !== a.remainder) return b.remainder - a.remainder
    return a.rank - b.rank
  })
  const bonusIds = new Set(sortedForRemainder.slice(0, leftover).map((item) => item.participantId))

  const splits: ExpenseShare[] = provisional.map((item) => ({
    participantId: item.participantId,
    cents: item.floorCents + (bonusIds.has(item.participantId) ? 1 : 0),
    percentageBps: item.percentageBps,
  }))

  return { ok: true, splits }
}

/**
 * Resolves the integer-cent shares for an expense, computing deterministic fair equal
 * splits for legacy expenses that did not store explicit `splits`.
 */
export function resolveExpenseSplits(
  expense: SharedExpense,
  participants: readonly SpaceParticipant[],
): ExpenseShare[] {
  if (Array.isArray(expense.splits) && expense.splits.length > 0) {
    return expense.splits
  }
  const participantIds = participants.map((p) => p.id)
  if (participantIds.length === 0) return []
  const computed = calculateEqualSplits(expense.cents, participantIds, expense.payer)
  return computed.ok ? computed.splits : []
}

/**
 * Simplifies net balances into a minimal set of repayment transfers.
 * Uses an exact-match pass first (eliminating pairs in 1 transfer) followed by
 * greedy largest-debtor to largest-creditor matching.
 */
export function simplifySpaceDebts(balances: readonly ParticipantBalance[]): SimplifiedTransfer[] {
  const debtors = balances
    .filter((b) => b.cents < 0)
    .map((b, idx) => ({ participantId: b.participantId, name: b.name, amount: -b.cents, idx }))
  const creditors = balances
    .filter((b) => b.cents > 0)
    .map((b, idx) => ({ participantId: b.participantId, name: b.name, amount: b.cents, idx }))

  const transfers: SimplifiedTransfer[] = []

  // Exact-match pass: if a debtor owes the exact amount a creditor is owed, settle in one transfer.
  for (const debtor of debtors) {
    if (debtor.amount === 0) continue
    const exactCreditor = creditors.find((c) => c.amount === debtor.amount)
    if (exactCreditor) {
      transfers.push({
        fromParticipantId: debtor.participantId,
        fromName: debtor.name,
        toParticipantId: exactCreditor.participantId,
        toName: exactCreditor.name,
        cents: debtor.amount,
      })
      debtor.amount = 0
      exactCreditor.amount = 0
    }
  }

  const remainingDebtors = debtors.filter((d) => d.amount > 0)
  const remainingCreditors = creditors.filter((c) => c.amount > 0)

  while (remainingDebtors.length > 0 && remainingCreditors.length > 0) {
    remainingDebtors.sort((a, b) => (b.amount !== a.amount ? b.amount - a.amount : a.idx - b.idx))
    remainingCreditors.sort((a, b) => (b.amount !== a.amount ? b.amount - a.amount : a.idx - b.idx))

    const debtor = remainingDebtors[0]
    const creditor = remainingCreditors[0]
    const transfer = Math.min(debtor.amount, creditor.amount)

    transfers.push({
      fromParticipantId: debtor.participantId,
      fromName: debtor.name,
      toParticipantId: creditor.participantId,
      toName: creditor.name,
      cents: transfer,
    })

    debtor.amount -= transfer
    creditor.amount -= transfer

    if (debtor.amount === 0) remainingDebtors.shift()
    if (creditor.amount === 0) remainingCreditors.shift()
  }

  return transfers
}

/**
 * Computes net balances for every participant in the space and simplified transfers.
 * Positive balance means the participant is owed money; negative means they owe money.
 */
export function computeSpaceBalances(space: Space): SpaceBalanceSummary {
  const normalized = normalizeSpace(space)
  const totals = new Map<string, number>()
  for (const p of normalized.participants) {
    totals.set(p.id, 0)
  }

  for (const expense of normalized.expenses) {
    totals.set(expense.payer, (totals.get(expense.payer) ?? 0) + expense.cents)
    const splits = resolveExpenseSplits(expense, normalized.participants)
    for (const share of splits) {
      totals.set(share.participantId, (totals.get(share.participantId) ?? 0) - share.cents)
    }
  }

  for (const settlement of normalized.settlements) {
    if (settlement.voidedAt) continue
    totals.set(
      settlement.fromParticipantId,
      (totals.get(settlement.fromParticipantId) ?? 0) + settlement.cents,
    )
    totals.set(
      settlement.toParticipantId,
      (totals.get(settlement.toParticipantId) ?? 0) - settlement.cents,
    )
  }

  const balances: ParticipantBalance[] = normalized.participants.map((p) => ({
    participantId: p.id,
    name: p.name,
    isLocal: p.id === LOCAL_PARTICIPANT_ID,
    cents: totals.get(p.id) ?? 0,
  }))

  const myNetCents = totals.get(LOCAL_PARTICIPANT_ID) ?? 0
  const simplifiedTransfers = simplifySpaceDebts(balances)

  return { balances, myNetCents, simplifiedTransfers }
}

/**
 * Finds who pays a recurring shared expense. A two-person schedule stores 'other': it maps to
 * that participant, or to the only non-local one. With several candidates it stays unresolved.
 */
export function resolveSchedulePayer(space: Space, payer: string): SpaceParticipant | undefined {
  const { participants } = normalizeSpace(space)
  const exact = participants.find((p) => p.id === payer)
  if (exact || payer !== LEGACY_OTHER_PARTICIPANT_ID) return exact
  const others = participants.filter((p) => p.id !== LOCAL_PARTICIPANT_ID)
  return others.length === 1 ? others[0] : undefined
}

export function participantNameById(space: NormalizedSpace, participantId: string): string {
  return space.participants.find((p) => p.id === participantId)?.name ?? 'Partecipante'
}

export function updateSharedSpace(
  ledger: Ledger,
  spaceId: string,
  input: { name: string; legacyMember?: string },
): Ledger {
  const space = ledger.spaces.find((s) => s.id === spaceId)
  if (!space) throw new Error('Spazio non trovato.')
  const name = input.name.trim()
  if (!name) throw new Error('Inserisci il nome dello spazio.')
  const normalized = normalizeSpace(space)
  const participant = normalized.participants.find((p) => p.id === LEGACY_OTHER_PARTICIPANT_ID)
  const legacyMember = input.legacyMember?.trim()
  if (participant && input.legacyMember !== undefined && !legacyMember)
    throw new Error('Inserisci il nome del partecipante.')
  if (
    legacyMember &&
    normalized.participants.some(
      (p) => p !== participant && p.name.toLowerCase() === legacyMember.toLowerCase(),
    )
  ) {
    throw new Error('Il nome è già usato da un altro partecipante.')
  }
  const participants = normalized.participants.map((p) =>
    p === participant && legacyMember ? { ...p, name: legacyMember } : p,
  )
  return {
    ...ledger,
    spaces: ledger.spaces.map((s) =>
      s.id === spaceId ? { ...normalized, name, participants } : s,
    ),
  }
}

export function recordSharedExpense(
  ledger: Ledger,
  params: {
    spaceId: string
    expenseId?: string
    date?: string
    label: string
    cents: number
    payer: string
    splitMode: SplitMode
    splits: ExpenseShare[]
    linkAccountId?: string
  },
): Ledger {
  const targetSpace = ledger.spaces.find((s) => s.id === params.spaceId)
  if (!targetSpace) return ledger
  const normalized = normalizeSpace(targetSpace)
  const existing = normalized.expenses.find((e) => e.id === params.expenseId)
  if (params.expenseId && !existing) return ledger
  const existingMovement = ledger.movements.find((m) => m.id === existing?.linkedMovementId)
  // No date is allowed only for undated expenses with no movement in Spese.
  if (params.date !== undefined ? !isValidIsoDate(params.date) : Boolean(existingMovement)) {
    throw new Error('Inserisci una data valida.')
  }
  const accountId = existingMovement?.account ?? params.linkAccountId
  const myShare = params.splits.find((s) => s.participantId === LOCAL_PARTICIPANT_ID)?.cents ?? 0
  const cashCents = params.payer === LOCAL_PARTICIPANT_ID ? -params.cents : 0
  let linkedMovement: Movement | undefined
  if (accountId && params.date && (existingMovement || cashCents !== 0 || myShare > 0)) {
    linkedMovement = {
      ...existingMovement,
      id: existingMovement?.id ?? crypto.randomUUID(),
      account: accountId,
      date: params.date,
      label: `${params.label} (${normalized.name})`,
      cents: cashCents,
      kind: 'expense',
      personalExpenseCents: myShare,
    }
  }

  const expense: SharedExpense = {
    id: existing?.id ?? crypto.randomUUID(),
    ...(params.date && { date: params.date }),
    label: params.label,
    cents: params.cents,
    payer: params.payer,
    splitMode: params.splitMode,
    splits: params.splits,
    ...(linkedMovement && {
      linkedMovementId: linkedMovement.id,
      linkedAccountId: linkedMovement.account,
    }),
    ...(existing?.scheduleId && { scheduleId: existing.scheduleId }),
    ...(existing?.scheduleCycleDate && { scheduleCycleDate: existing.scheduleCycleDate }),
  }
  const expenses = existing
    ? normalized.expenses.map((e) => (e.id === existing.id ? expense : e))
    : [...normalized.expenses, expense]
  const updatedSpace = { ...normalized, expenses }

  let movements = ledger.movements
  if (linkedMovement) {
    const movement = linkedMovement
    movements = existingMovement
      ? movements.map((m) => (m.id === movement.id ? movement : m))
      : [...movements, movement]
  }
  return {
    ...ledger,
    movements,
    spaces: ledger.spaces.map((s) => (s.id === params.spaceId ? updatedSpace : s)),
  }
}

export function deleteSharedExpense(
  ledger: Ledger,
  spaceId: string,
  expenseId: string,
  removeLinkedMovement: boolean,
): Ledger {
  const targetSpace = ledger.spaces.find((s) => s.id === spaceId)
  if (!targetSpace) return ledger
  const normalized = normalizeSpace(targetSpace)
  const expense = normalized.expenses.find((e) => e.id === expenseId)
  if (!expense) return ledger

  const updatedSpace: NormalizedSpace = {
    ...normalized,
    expenses: normalized.expenses.filter((e) => e.id !== expenseId),
  }

  let movements = ledger.movements
  if (expense.linkedMovementId) {
    movements = removeLinkedMovement
      ? movements.filter((m) => m.id !== expense.linkedMovementId)
      : releaseSharedMovements(movements, new Set([expense.linkedMovementId]))
  }

  return {
    ...ledger,
    movements,
    spaces: ledger.spaces.map((s) => (s.id === spaceId ? updatedSpace : s)),
  }
}

export function recordSettlement(
  ledger: Ledger,
  params: {
    spaceId: string
    date: string
    fromParticipantId: string
    toParticipantId: string
    cents: number
    note?: string
    linkAccountId?: string
  },
): Ledger {
  const targetSpace = ledger.spaces.find((s) => s.id === params.spaceId)
  if (!targetSpace) return ledger
  if (params.fromParticipantId === params.toParticipantId || params.cents <= 0) return ledger
  if (!isValidIsoDate(params.date)) throw new Error('Inserisci una data valida.')
  const normalized = normalizeSpace(targetSpace)

  let linkedMovement: Movement | undefined
  if (
    params.linkAccountId &&
    (params.fromParticipantId === LOCAL_PARTICIPANT_ID ||
      params.toParticipantId === LOCAL_PARTICIPANT_ID)
  ) {
    const isReceiving = params.toParticipantId === LOCAL_PARTICIPANT_ID
    const counterpartyName = participantNameById(
      normalized,
      isReceiving ? params.fromParticipantId : params.toParticipantId,
    )
    linkedMovement = {
      id: crypto.randomUUID(),
      account: params.linkAccountId,
      date: params.date,
      label: isReceiving
        ? `Rimborso da ${counterpartyName} (${normalized.name})`
        : `Regolamento a ${counterpartyName} (${normalized.name})`,
      cents: isReceiving ? params.cents : -params.cents,
      kind: isReceiving ? 'income' : 'expense',
      personalExpenseCents: 0,
    }
  }

  const settlement: SpaceSettlement = {
    id: crypto.randomUUID(),
    date: params.date,
    fromParticipantId: params.fromParticipantId,
    toParticipantId: params.toParticipantId,
    cents: params.cents,
    ...(params.note?.trim() && { note: params.note.trim() }),
    ...(linkedMovement && {
      linkedMovementId: linkedMovement.id,
      linkedAccountId: params.linkAccountId,
    }),
  }

  const updatedSpace: NormalizedSpace = {
    ...normalized,
    settlements: [...normalized.settlements, settlement],
  }

  return {
    ...ledger,
    movements: linkedMovement ? [...ledger.movements, linkedMovement] : ledger.movements,
    spaces: ledger.spaces.map((s) => (s.id === params.spaceId ? updatedSpace : s)),
  }
}

export function voidSettlement(
  ledger: Ledger,
  spaceId: string,
  settlementId: string,
  removeLinkedMovement: boolean,
  voidedAt: string = new Date().toISOString(),
): Ledger {
  const targetSpace = ledger.spaces.find((s) => s.id === spaceId)
  if (!targetSpace) return ledger
  const normalized = normalizeSpace(targetSpace)
  const target = normalized.settlements.find((st) => st.id === settlementId)
  if (!target || target.voidedAt) return ledger

  const updatedSpace: NormalizedSpace = {
    ...normalized,
    settlements: normalized.settlements.map((st) =>
      st.id === settlementId ? { ...st, voidedAt } : st,
    ),
  }

  let movements = ledger.movements
  if (target.linkedMovementId) {
    movements = removeLinkedMovement
      ? movements.filter((m) => m.id !== target.linkedMovementId)
      : releaseSharedMovements(movements, new Set([target.linkedMovementId]))
  }

  return {
    ...ledger,
    movements,
    spaces: ledger.spaces.map((s) => (s.id === spaceId ? updatedSpace : s)),
  }
}

const splitModeLabels: Record<SplitMode, string> = {
  equal: 'Uguale',
  exact: 'Importi esatti',
  percentage: 'Percentuali',
}

function formatCentsDecimal(cents: number): string {
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents)
  const euros = Math.floor(abs / 100)
  const rem = String(abs % 100).padStart(2, '0')
  return `${sign}${euros}.${rem}`
}

function formatSplitDetails(space: NormalizedSpace, expense: SharedExpense): string {
  const splits = resolveExpenseSplits(expense, space.participants)
  return splits
    .map((share) => {
      const name = participantNameById(space, share.participantId)
      const pct =
        share.percentageBps !== undefined
          ? ` (${(share.percentageBps / 100).toFixed(2).replace(/\.00$/, '')}%)`
          : ''
      return `${name}: ${formatCentsDecimal(share.cents)} EUR${pct}`
    })
    .join('; ')
}

/**
 * Exports a space's expenses, settlements, balances, and simplified transfers as RFC 4180 CSV.
 */
export function exportSpaceCsv(space: Space): string {
  const normalized = normalizeSpace(space)
  const summary = computeSpaceBalances(normalized)

  const header = [
    'Tipo',
    'Data',
    'Descrizione',
    'Pagato da',
    'Destinatario',
    'Importo EUR',
    'Modalita',
    'Ripartizione',
    'Stato',
  ]
  const rows: string[][] = [header]

  for (const expense of normalized.expenses) {
    const mode = expense.splitMode ?? 'equal'
    rows.push([
      'Spesa',
      expense.date ?? '',
      expense.label,
      participantNameById(normalized, expense.payer),
      '',
      formatCentsDecimal(expense.cents),
      splitModeLabels[mode],
      formatSplitDetails(normalized, expense),
      'Attiva',
    ])
  }

  for (const settlement of normalized.settlements) {
    const fromName = participantNameById(normalized, settlement.fromParticipantId)
    const toName = participantNameById(normalized, settlement.toParticipantId)
    rows.push([
      'Regolamento',
      settlement.date,
      settlement.note ? `Regolamento: ${settlement.note}` : 'Regolamento',
      fromName,
      toName,
      formatCentsDecimal(settlement.cents),
      'Regolamento',
      `${fromName} -> ${toName}: ${formatCentsDecimal(settlement.cents)} EUR`,
      settlement.voidedAt ? 'Annullato' : 'Attivo',
    ])
  }

  for (const balance of summary.balances) {
    const status =
      balance.cents === 0 ? 'In pari' : balance.cents > 0 ? 'Deve ricevere' : 'Deve dare'
    rows.push([
      'Saldo',
      '',
      `Saldo netto ${balance.name}`,
      balance.name,
      '',
      formatCentsDecimal(balance.cents),
      'Riepilogo',
      status,
      'Attivo',
    ])
  }

  for (const transfer of summary.simplifiedTransfers) {
    rows.push([
      'Trasferimento suggerito',
      '',
      'Regolamento semplificato',
      transfer.fromName,
      transfer.toName,
      formatCentsDecimal(transfer.cents),
      'Semplificato',
      `${transfer.fromName} -> ${transfer.toName}: ${formatCentsDecimal(transfer.cents)} EUR`,
      'Suggerito',
    ])
  }

  // Amounts are the only cells that may start with a minus sign.
  const amountColumn = header.indexOf('Importo EUR')
  return rows
    .map((row) =>
      row
        .map((cell, column) =>
          column === amountColumn ? escapeCsvField(cell) : formatCsvTextCell(cell),
        )
        .join(','),
    )
    .join('\r\n')
}

/**
 * Exports a space's balances, simplified transfers, expenses, and settlements as plain text.
 */
export function exportSpaceText(space: Space, money: (cents: number) => string): string {
  const normalized = normalizeSpace(space)
  const summary = computeSpaceBalances(normalized)
  const signed = (cents: number) => (cents > 0 ? `+${money(cents)}` : money(cents))

  const lines: string[] = [
    `Spazio condiviso: ${normalized.name}`,
    `Partecipanti: ${normalized.participants.map((p) => p.name).join(', ')}`,
    '',
    'Saldi attuali:',
    ...summary.balances.map((b) => `- ${b.name}: ${signed(b.cents)}`),
  ]

  lines.push('', 'Pagamenti suggeriti:')
  if (summary.simplifiedTransfers.length === 0) {
    lines.push('- Tutti i saldi sono in pari.')
  } else {
    for (const transfer of summary.simplifiedTransfers) {
      lines.push(`- ${transfer.fromName} -> ${transfer.toName}: ${money(transfer.cents)}`)
    }
  }

  lines.push('', `Spese (${normalized.expenses.length}):`)
  if (normalized.expenses.length === 0) {
    lines.push('- Nessuna spesa registrata.')
  } else {
    for (const expense of normalized.expenses) {
      const datePrefix = expense.date ? `${expense.date} · ` : ''
      const mode = splitModeLabels[expense.splitMode ?? 'equal']
      const payerName = participantNameById(normalized, expense.payer)
      lines.push(
        `- ${datePrefix}${expense.label} · ${money(expense.cents)} · pagato da ${payerName} (${mode}) [${formatSplitDetails(normalized, expense)}]`,
      )
    }
  }

  lines.push('', `Regolamenti (${normalized.settlements.length}):`)
  if (normalized.settlements.length === 0) {
    lines.push('- Nessun regolamento registrato.')
  } else {
    for (const settlement of normalized.settlements) {
      const fromName = participantNameById(normalized, settlement.fromParticipantId)
      const toName = participantNameById(normalized, settlement.toParticipantId)
      const status = settlement.voidedAt ? ' [ANNULLATO]' : ''
      const note = settlement.note ? ` · ${settlement.note}` : ''
      lines.push(
        `- ${settlement.date} · ${fromName} -> ${toName} · ${money(settlement.cents)}${note}${status}`,
      )
    }
  }

  return lines.join('\n')
}

/**
 * Builds a sanitized space summary for LocalCopilot with zero raw internal IDs.
 */
export function buildSpaceCopilotSummary(space: Space, money: (cents: number) => string) {
  const normalized = normalizeSpace(space)
  const summary = computeSpaceBalances(normalized)
  const signed = (cents: number) => (cents > 0 ? `+${money(cents)}` : money(cents))

  return {
    nome: normalized.name,
    partecipanti: normalized.participants.map((p) => p.name),
    mioSaldoNetto: signed(summary.myNetCents),
    saldi: summary.balances.map((b) => ({
      partecipante: b.name,
      saldo: signed(b.cents),
    })),
    pagamentiSuggeriti: summary.simplifiedTransfers.map((t) => ({
      da: t.fromName,
      a: t.toName,
      importo: money(t.cents),
    })),
    speseRecenti: normalized.expenses
      .slice(-15)
      .reverse()
      .map((expense) => ({
        data: expense.date ?? null,
        descrizione: expense.label,
        pagatoDa: participantNameById(normalized, expense.payer),
        importo: money(expense.cents),
        modalita: splitModeLabels[expense.splitMode ?? 'equal'],
        quote: resolveExpenseSplits(expense, normalized.participants).map((share) => ({
          partecipante: participantNameById(normalized, share.participantId),
          importo: money(share.cents),
        })),
      })),
    regolamenti: normalized.settlements
      .slice(-10)
      .reverse()
      .map((settlement) => ({
        data: settlement.date,
        da: participantNameById(normalized, settlement.fromParticipantId),
        a: participantNameById(normalized, settlement.toParticipantId),
        importo: money(settlement.cents),
        stato: settlement.voidedAt ? 'annullato' : 'attivo',
        ...(settlement.note && { note: settlement.note }),
      })),
  }
}
