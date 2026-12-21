import type {
  Ledger,
  Movement,
  PersonalRecurringSchedule,
  RecurringFrequency,
  RecurringSchedule,
  SharedExpense,
  SharedRecurringSchedule,
  WeekendShift,
} from './ledgerVault.ts'

export type UpcomingWindowDays = 7 | 14 | 30
export type DueScheduleStatus = 'overdue' | 'today' | 'upcoming'

export type DueScheduleItem = {
  schedule: RecurringSchedule
  status: DueScheduleStatus
  daysUntilDue: number
}

const SHORT_MONTHS_IT = [
  'gen', 'feb', 'mar', 'apr', 'mag', 'giu',
  'lug', 'ago', 'set', 'ott', 'nov', 'dic',
] as const

export function todayIsoDate(now: Date = new Date()): string {
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function parseIsoDateParts(iso: string): { year: number; month: number; day: number } {
  const [y, m, d] = iso.split('-').map(Number)
  return { year: y, month: m, day: d }
}

export function formatIsoDateParts(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

export function addDaysIso(iso: string, days: number): string {
  const { year, month, day } = parseIsoDateParts(iso)
  const dt = new Date(Date.UTC(year, month - 1, day + days))
  return formatIsoDateParts(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate())
}

export function diffDaysIso(fromIso: string, toIso: string): number {
  const a = parseIsoDateParts(fromIso)
  const b = parseIsoDateParts(toIso)
  const msA = Date.UTC(a.year, a.month - 1, a.day)
  const msB = Date.UTC(b.year, b.month - 1, b.day)
  return Math.round((msB - msA) / 86_400_000)
}

export function applyWeekendShift(iso: string, shift: WeekendShift): string {
  if (shift === 'none') return iso
  const { year, month, day } = parseIsoDateParts(iso)
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  if (dow === 6) {
    return addDaysIso(iso, shift === 'previous' ? -1 : 2)
  }
  if (dow === 0) {
    return addDaysIso(iso, shift === 'previous' ? -2 : 1)
  }
  return iso
}

function addMonthsClamped(iso: string, monthsToAdd: number, targetDay?: number, useLastDay = false): string {
  const { year, month, day } = parseIsoDateParts(iso)
  const totalMonths = year * 12 + (month - 1) + monthsToAdd
  const nextYear = Math.floor(totalMonths / 12)
  const nextMonth = (totalMonths % 12) + 1
  const maxDay = daysInMonth(nextYear, nextMonth)
  const clampedDay = useLastDay ? maxDay : Math.min(Math.max(1, targetDay ?? day), maxDay)
  return formatIsoDateParts(nextYear, nextMonth, clampedDay)
}

export function computeInitialDueDates(
  startDate: string,
  frequency: RecurringFrequency,
  dayOfMonth: number | undefined,
  weekendShift: WeekendShift,
): { baseDueDate: string; nextDueDate: string; resolvedDayOfMonth?: number } {
  const { year, month, day } = parseIsoDateParts(startDate)
  let baseDueDate = startDate
  let resolvedDayOfMonth: number | undefined

  if (frequency === 'monthly-last') {
    baseDueDate = formatIsoDateParts(year, month, daysInMonth(year, month))
  } else if (frequency === 'monthly' || frequency === 'quarterly' || frequency === 'yearly') {
    resolvedDayOfMonth = Math.min(31, Math.max(1, dayOfMonth ?? day))
    const maxDay = daysInMonth(year, month)
    baseDueDate = formatIsoDateParts(year, month, Math.min(resolvedDayOfMonth, maxDay))
  }

  return {
    baseDueDate,
    nextDueDate: applyWeekendShift(baseDueDate, weekendShift),
    resolvedDayOfMonth,
  }
}

export function advanceScheduleCycle(schedule: RecurringSchedule): { baseDueDate: string; nextDueDate: string } {
  const anchor = schedule.baseDueDate ?? schedule.nextDueDate
  let nextBase: string
  switch (schedule.frequency) {
    case 'weekly':
      nextBase = addDaysIso(anchor, 7)
      break
    case 'biweekly':
      nextBase = addDaysIso(anchor, 14)
      break
    case 'monthly':
      nextBase = addMonthsClamped(anchor, 1, schedule.dayOfMonth)
      break
    case 'monthly-last':
      nextBase = addMonthsClamped(anchor, 1, undefined, true)
      break
    case 'quarterly':
      nextBase = addMonthsClamped(anchor, 3, schedule.dayOfMonth)
      break
    case 'yearly':
      nextBase = addMonthsClamped(anchor, 12, schedule.dayOfMonth)
      break
  }
  return {
    baseDueDate: nextBase,
    nextDueDate: applyWeekendShift(nextBase, schedule.weekendShift),
  }
}

export function getRecurringSchedules(ledger: Ledger): RecurringSchedule[] {
  return ledger.recurringSchedules ?? []
}

export function deriveDueSchedules(
  schedules: readonly RecurringSchedule[] | undefined,
  today: string,
  windowDays: UpcomingWindowDays,
  options?: { scope?: 'personal' | 'shared'; spaceId?: string },
): DueScheduleItem[] {
  if (!schedules || schedules.length === 0) return []
  const horizon = addDaysIso(today, windowDays)
  const items: DueScheduleItem[] = []
  for (const schedule of schedules) {
    if (schedule.paused) continue
    if (options?.scope && schedule.scope !== options.scope) continue
    if (options?.spaceId && (schedule.scope !== 'shared' || schedule.spaceId !== options.spaceId)) continue
    if (schedule.nextDueDate > horizon) continue
    const daysUntilDue = diffDaysIso(today, schedule.nextDueDate)
    const status: DueScheduleStatus = daysUntilDue < 0 ? 'overdue' : daysUntilDue === 0 ? 'today' : 'upcoming'
    items.push({ schedule, status, daysUntilDue })
  }
  items.sort((a, b) =>
    a.schedule.nextDueDate.localeCompare(b.schedule.nextDueDate) ||
    a.schedule.label.localeCompare(b.schedule.label, 'it'),
  )
  return items
}

function isValidIsoDateString(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false
  const { year, month, day } = parseIsoDateParts(iso)
  if (month < 1 || month > 12) return false
  return day >= 1 && day <= daysInMonth(year, month)
}

export function createPersonalSchedule(params: {
  id?: string
  label: string
  cents: number
  kind: Movement['kind']
  account: string
  targetAccount?: string
  categoryId?: string
  startDate: string
  frequency: RecurringFrequency
  dayOfMonth?: number
  weekendShift: WeekendShift
}): PersonalRecurringSchedule {
  const { baseDueDate, nextDueDate, resolvedDayOfMonth } = computeInitialDueDates(
    params.startDate,
    params.frequency,
    params.dayOfMonth,
    params.weekendShift,
  )
  return {
    id: params.id ?? crypto.randomUUID(),
    scope: 'personal',
    label: params.label,
    cents: params.cents,
    kind: params.kind,
    account: params.account,
    ...(params.kind === 'transfer' && params.targetAccount ? { targetAccount: params.targetAccount } : {}),
    ...(params.kind !== 'transfer' && params.categoryId ? { categoryId: params.categoryId } : {}),
    frequency: params.frequency,
    ...(resolvedDayOfMonth !== undefined ? { dayOfMonth: resolvedDayOfMonth } : {}),
    weekendShift: params.weekendShift,
    baseDueDate,
    nextDueDate,
  }
}

export function createSharedSchedule(params: {
  id?: string
  spaceId: string
  label: string
  cents: number
  payer: SharedExpense['payer']
  startDate: string
  frequency: RecurringFrequency
  dayOfMonth?: number
  weekendShift: WeekendShift
}): SharedRecurringSchedule {
  const { baseDueDate, nextDueDate, resolvedDayOfMonth } = computeInitialDueDates(
    params.startDate,
    params.frequency,
    params.dayOfMonth,
    params.weekendShift,
  )
  return {
    id: params.id ?? crypto.randomUUID(),
    scope: 'shared',
    spaceId: params.spaceId,
    label: params.label,
    cents: params.cents,
    payer: params.payer,
    frequency: params.frequency,
    ...(resolvedDayOfMonth !== undefined ? { dayOfMonth: resolvedDayOfMonth } : {}),
    weekendShift: params.weekendShift,
    baseDueDate,
    nextDueDate,
  }
}

export function addRecurringSchedule(ledger: Ledger, schedule: RecurringSchedule): Ledger {
  return {
    ...ledger,
    recurringSchedules: [...getRecurringSchedules(ledger), schedule],
  }
}

export type PostScheduleResult =
  | { ledger: Ledger; posted: true; nextDueDate: string }
  | {
      ledger: Ledger
      posted: false
      reason:
        | 'not-found'
        | 'paused'
        | 'already-posted'
        | 'invalid-amount'
        | 'invalid-transfer'
        | 'missing-account'
        | 'missing-target-account'
        | 'missing-space'
    }

export function postDueSchedule(
  ledger: Ledger,
  scheduleId: string,
  options?: { amountCents?: number; updateDefaultAmount?: boolean },
): PostScheduleResult {
  const schedules = getRecurringSchedules(ledger)
  const schedule = schedules.find(s => s.id === scheduleId)
  if (!schedule) return { ledger, posted: false, reason: 'not-found' }
  if (schedule.paused) return { ledger, posted: false, reason: 'paused' }

  const effectiveCents = options?.amountCents ?? schedule.cents
  if (!Number.isInteger(effectiveCents) || effectiveCents <= 0) {
    return { ledger, posted: false, reason: 'invalid-amount' }
  }

  const cycleDate = schedule.nextDueDate
  if (schedule.lastPostedCycleDate === cycleDate) {
    return { ledger, posted: false, reason: 'already-posted' }
  }

  const advanced = advanceScheduleCycle(schedule)
  const nextSchedules = schedules.map(s =>
    s.id === schedule.id
      ? {
          ...s,
          cents: options?.updateDefaultAmount ? effectiveCents : s.cents,
          baseDueDate: advanced.baseDueDate,
          nextDueDate: advanced.nextDueDate,
          lastPostedCycleDate: cycleDate,
        }
      : s,
  )

  if (schedule.scope === 'personal') {
    const alreadyPosted = ledger.movements.some(
      m => m.scheduleId === schedule.id && m.scheduleCycleDate === cycleDate,
    )
    if (alreadyPosted) {
      return { ledger, posted: false, reason: 'already-posted' }
    }
    if (!ledger.accounts.some(a => a.id === schedule.account)) {
      return { ledger, posted: false, reason: 'missing-account' }
    }
    if (schedule.kind === 'transfer') {
      if (!schedule.targetAccount || schedule.targetAccount === schedule.account) {
        return { ledger, posted: false, reason: 'invalid-transfer' }
      }
      if (!ledger.accounts.some(a => a.id === schedule.targetAccount)) {
        return { ledger, posted: false, reason: 'missing-target-account' }
      }
    }
    const validCategoryId =
      schedule.kind !== 'transfer' &&
      schedule.categoryId &&
      (!ledger.categories || ledger.categories.some(c => c.id === schedule.categoryId))
        ? schedule.categoryId
        : undefined
    const transferGroup = schedule.kind === 'transfer' && schedule.targetAccount ? crypto.randomUUID() : undefined
    const baseMovement: Movement = {
      id: crypto.randomUUID(),
      account: schedule.account,
      date: cycleDate,
      label: schedule.label,
      kind: schedule.kind,
      cents: schedule.kind === 'income' ? effectiveCents : -effectiveCents,
      ...(validCategoryId ? { categoryId: validCategoryId } : {}),
      ...(transferGroup ? { transferGroup } : {}),
      scheduleId: schedule.id,
      scheduleCycleDate: cycleDate,
    }
    const movements = [...ledger.movements, baseMovement]
    if (schedule.kind === 'transfer' && schedule.targetAccount) {
      movements.push({
        ...baseMovement,
        id: crypto.randomUUID(),
        account: schedule.targetAccount,
        cents: effectiveCents,
      })
    }
    return {
      ledger: { ...ledger, movements, recurringSchedules: nextSchedules },
      posted: true,
      nextDueDate: advanced.nextDueDate,
    }
  }

  const targetSpace = ledger.spaces.find(s => s.id === schedule.spaceId)
  if (!targetSpace) return { ledger, posted: false, reason: 'missing-space' }
  const alreadyPosted = targetSpace.expenses.some(
    e => e.scheduleId === schedule.id && e.scheduleCycleDate === cycleDate,
  )
  if (alreadyPosted) {
    return { ledger, posted: false, reason: 'already-posted' }
  }
  const newExpense: SharedExpense = {
    id: crypto.randomUUID(),
    label: schedule.label,
    cents: effectiveCents,
    payer: schedule.payer,
    date: cycleDate,
    scheduleId: schedule.id,
    scheduleCycleDate: cycleDate,
  }
  const spaces = ledger.spaces.map(s =>
    s.id === schedule.spaceId ? { ...s, expenses: [...s.expenses, newExpense] } : s,
  )
  return {
    ledger: { ...ledger, spaces, recurringSchedules: nextSchedules },
    posted: true,
    nextDueDate: advanced.nextDueDate,
  }
}

export function skipDueSchedule(ledger: Ledger, scheduleId: string): Ledger {
  const schedules = getRecurringSchedules(ledger)
  return {
    ...ledger,
    recurringSchedules: schedules.map(s => {
      if (s.id !== scheduleId) return s
      const advanced = advanceScheduleCycle(s)
      return { ...s, baseDueDate: advanced.baseDueDate, nextDueDate: advanced.nextDueDate }
    }),
  }
}

export function togglePauseSchedule(ledger: Ledger, scheduleId: string): Ledger {
  const schedules = getRecurringSchedules(ledger)
  return {
    ...ledger,
    recurringSchedules: schedules.map(s =>
      s.id === scheduleId ? { ...s, paused: !s.paused } : s,
    ),
  }
}

export type UpdateSchedulePatch = {
  label?: string
  cents?: number
  account?: string
  targetAccount?: string
  categoryId?: string | null
  payer?: SharedExpense['payer']
  frequency?: RecurringFrequency
  dayOfMonth?: number
  weekendShift?: WeekendShift
  nextDueDate?: string
}

export type UpdateScheduleResult =
  | { ok: true; ledger: Ledger; schedule: RecurringSchedule }
  | { ok: false; error: string }

export function updateSchedule(
  ledger: Ledger,
  scheduleId: string,
  patch: UpdateSchedulePatch,
): UpdateScheduleResult {
  const schedules = getRecurringSchedules(ledger)
  const existing = schedules.find(s => s.id === scheduleId)
  if (!existing) return { ok: false, error: 'Ricorrenza non trovata.' }

  const label = (patch.label ?? existing.label).trim()
  if (!label) return { ok: false, error: 'Inserisci una descrizione per la ricorrenza.' }

  const cents = patch.cents ?? existing.cents
  if (!Number.isInteger(cents) || cents <= 0) {
    return { ok: false, error: 'Inserisci un importo maggiore di zero.' }
  }

  const frequency = patch.frequency ?? existing.frequency
  const weekendShift = patch.weekendShift ?? existing.weekendShift
  const anchorDate = patch.nextDueDate !== undefined
    ? patch.nextDueDate.trim()
    : (existing.baseDueDate ?? existing.nextDueDate)
  if (!isValidIsoDateString(anchorDate)) {
    return { ok: false, error: 'Seleziona una data valida per la prossima scadenza.' }
  }

  const supportsDayOfMonth = frequency === 'monthly' || frequency === 'quarterly' || frequency === 'yearly'
  let effectiveDayOfMonth: number | undefined
  if (supportsDayOfMonth) {
    if (patch.dayOfMonth !== undefined) {
      if (!Number.isInteger(patch.dayOfMonth) || patch.dayOfMonth < 1 || patch.dayOfMonth > 31) {
        return { ok: false, error: 'Inserisci un giorno del mese compreso tra 1 e 31.' }
      }
      effectiveDayOfMonth = patch.dayOfMonth
    } else if (patch.nextDueDate !== undefined) {
      effectiveDayOfMonth = undefined
    } else {
      effectiveDayOfMonth = existing.dayOfMonth
    }
  }

  const { baseDueDate, nextDueDate, resolvedDayOfMonth } = computeInitialDueDates(
    anchorDate,
    frequency,
    effectiveDayOfMonth,
    weekendShift,
  )

  let updated: RecurringSchedule
  if (existing.scope === 'personal') {
    const account = patch.account ?? existing.account
    if (!ledger.accounts.some(a => a.id === account)) {
      return { ok: false, error: 'Seleziona un conto valido.' }
    }
    const {
      dayOfMonth: _oldDay,
      targetAccount: _oldTarget,
      categoryId: _oldCategory,
      ...baseExisting
    } = existing

    if (existing.kind === 'transfer') {
      const targetAccount = patch.targetAccount ?? existing.targetAccount
      if (!targetAccount || targetAccount === account || !ledger.accounts.some(a => a.id === targetAccount)) {
        return { ok: false, error: 'Scegli un conto di destinazione diverso e valido.' }
      }
      updated = {
        ...baseExisting,
        label,
        cents,
        account,
        targetAccount,
        frequency,
        ...(resolvedDayOfMonth !== undefined ? { dayOfMonth: resolvedDayOfMonth } : {}),
        weekendShift,
        baseDueDate,
        nextDueDate,
      }
    } else {
      let nextCategoryId: string | undefined
      if (patch.categoryId === undefined) {
        nextCategoryId = existing.categoryId
      } else if (patch.categoryId === null || patch.categoryId === '') {
        nextCategoryId = undefined
      } else {
        if (ledger.categories && !ledger.categories.some(c => c.id === patch.categoryId)) {
          return { ok: false, error: 'Seleziona una categoria valida.' }
        }
        nextCategoryId = patch.categoryId
      }
      updated = {
        ...baseExisting,
        label,
        cents,
        account,
        ...(nextCategoryId ? { categoryId: nextCategoryId } : {}),
        frequency,
        ...(resolvedDayOfMonth !== undefined ? { dayOfMonth: resolvedDayOfMonth } : {}),
        weekendShift,
        baseDueDate,
        nextDueDate,
      }
    }
  } else {
    if (!ledger.spaces.some(s => s.id === existing.spaceId)) {
      return { ok: false, error: 'Lo spazio condiviso collegato non esiste più.' }
    }
    const payer = patch.payer ?? existing.payer
    const { dayOfMonth: _oldDay, ...baseExisting } = existing
    updated = {
      ...baseExisting,
      label,
      cents,
      payer,
      frequency,
      ...(resolvedDayOfMonth !== undefined ? { dayOfMonth: resolvedDayOfMonth } : {}),
      weekendShift,
      baseDueDate,
      nextDueDate,
    }
  }

  return {
    ok: true,
    ledger: {
      ...ledger,
      recurringSchedules: schedules.map(s => (s.id === scheduleId ? updated : s)),
    },
    schedule: updated,
  }
}

export function deleteSchedule(ledger: Ledger, scheduleId: string): Ledger {
  const schedules = getRecurringSchedules(ledger)
  return {
    ...ledger,
    recurringSchedules: schedules.filter(s => s.id !== scheduleId),
  }
}

export function formatFrequencyLabel(frequency: RecurringFrequency): string {
  switch (frequency) {
    case 'weekly': return 'Settimanale'
    case 'biweekly': return 'Ogni 2 settimane'
    case 'monthly': return 'Mensile'
    case 'monthly-last': return 'Ultimo del mese'
    case 'quarterly': return 'Trimestrale'
    case 'yearly': return 'Annuale'
  }
}

export function formatWeekendShiftLabel(shift: WeekendShift): string {
  switch (shift) {
    case 'none': return 'Nessuno spostamento'
    case 'previous': return 'Giorno lavorativo precedente'
    case 'next': return 'Giorno lavorativo successivo'
  }
}

export function formatShortDateIt(iso: string): string {
  const { month, day } = parseIsoDateParts(iso)
  const monthLabel = SHORT_MONTHS_IT[month - 1] ?? String(month)
  return `${day} ${monthLabel}`
}

export function formatDueRelativeLabel(nextDueDate: string, today: string): string {
  const diff = diffDaysIso(today, nextDueDate)
  if (diff < 0) return `Scaduta il ${formatShortDateIt(nextDueDate)}`
  if (diff === 0) return 'Scade oggi'
  if (diff === 1) return 'Scade domani'
  return formatShortDateIt(nextDueDate)
}

export function formatCentsInput(cents: number): string {
  return (cents / 100).toFixed(2).replace('.', ',')
}

export function scheduleSignedCents(schedule: RecurringSchedule): number {
  if (schedule.scope === 'shared') return -schedule.cents
  return schedule.kind === 'income' ? schedule.cents : -schedule.cents
}
