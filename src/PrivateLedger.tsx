import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  assignMovementCategory,
  buildCategoryMap,
  computeMonthlyCategoryBreakdown,
  getDefaultBudgetMonth,
  UNCATEGORIZED_FILTER,
} from './categoriesBudgets'
import {
  CategoryBadge,
  CategoryManagementPanel,
  MonthlyBudgetPanel,
} from './CategoriesBudgetsSection'
import { CsvImportWizard } from './CsvImportWizard'
import { DestructiveConfirm } from './DestructiveConfirm'
import { FormErrorSummary, FormField } from './FormField'
import { Icon } from './Icon'
import { LiveStatus } from './LiveStatus'
import { LocalCopilotDrawer, LocalCopilotTrigger } from './LocalCopilot'
import { formatLedgerCopilotScope } from './localCopilotModel'
import {
  accountCurrency,
  DEFAULT_CURRENCY,
  formatCents,
  formatFxRate,
  formatIsoDateIt,
  isValidIsoDate,
  parseFxRate,
  SUPPORTED_CURRENCIES,
} from './formatters'
import { formatItalianDate, formatItalianDateTime } from './formatDate'
import { applyImportBatch, confirmImportRollback, describeImportRollbacks } from './historyImport'
import {
  accountCurrencyChange,
  addAccount,
  addMovement,
  bulkDeleteMovements,
  bulkUpdateMovements,
  canLinkAsTransfer,
  CROSS_CURRENCY_TRANSFER_ERROR,
  deleteAccount,
  deleteMovement,
  NEW_TRANSFER_LEG,
  oppositeLegs,
  formatCentsInput,
  linkMovementsAsTransfer,
  parseCents,
  setFxRatesToEur,
  unlinkTransfer,
  updateAccount,
  updateMovement,
} from './ledgerOperations'
import type { AccountCurrencyChange } from './ledgerOperations'
import { indexMovementLinks, linkedMovementMessage } from './movementLinks'
import { exportAccountsCsv, exportMovementsCsv, exportReadableJson } from './ledgerExport'
import { encryptedBackup, MIN_PASSPHRASE_LENGTH } from './ledgerVault'
import type {
  Account,
  AccountClassification,
  AccountSubtype,
  Ledger,
  Movement,
  RecurringFrequency,
  RecurringSchedule,
  WeekendShift,
  unlockVault,
} from './ledgerVault'
import {
  ACCOUNT_CLASSIFICATION_LABELS,
  ACCOUNT_SUBTYPE_LABELS,
  computeNetWorth,
  convertCentsToEur,
  defaultClassificationForProvider,
  getAccountClassification,
} from './netWorth'
import type { InvestmentAccountSummary, NetWorthSummary, NetWorthTrendPoint } from './netWorth'
import { DEFAULT_PAGE_SIZE, paginateItems, useIncrementalPagination } from './pagination'
import { AllocationBar } from './ProgressBars'
import { formatAllocationPct } from './progressBarFormat'
import {
  EMPTY_MOVEMENT_FILTERS,
  accountBalanceAt,
  isVerifiedBalanceOutdated,
  applyBulkKindChange,
  buildAccountMovementStats,
  buildAccountNames,
  buildPrivateLedgerCopilotContext,
  buildTransferPairMap,
  derivePeriodMovements,
  hasActiveMovementFilters,
  laterCheck,
  pruneSelectedMovementIds,
  reconcileAccountBalance,
  type LaterCheck,
  type MovementFilters,
  type MovementKindFilter,
} from './privateLedgerDerivations'
import { SharedSpacesSection } from './SharedSpacesSection'
import { useAsyncGuard } from './useAsyncGuard'
import {
  addRecurringSchedule,
  createPersonalSchedule,
  deleteSchedule,
  deriveDueSchedules,
  getRecurringSchedules,
  postDueSchedule,
  skipDueSchedule,
  todayIsoDate,
  togglePauseSchedule,
  updateSchedule,
} from './recurringSchedules'
import type { UpcomingWindowDays, UpdateScheduleInput } from './recurringSchedules'
import { RecurringFields, RecurringScheduleRow, UpcomingSchedulesPanel } from './RecurringQueue'
import { useFieldErrors } from './useFieldErrors'
import type { FieldErrors } from './useFieldErrors'
import { useFocusHandoff } from './useFocusHandoff'
import {
  buildTagSuggestions,
  collectLedgerTags,
  getTagColorVariant,
  MAX_MOVEMENT_NOTES_LENGTH,
  splitNotesAndTags,
} from './transactionTags'
import { nativeStorage } from './vaultStorage'
import './PrivateLedger.css'

type NewMovementKind = 'expense' | 'income' | 'transfer'
type Vault = Awaited<ReturnType<typeof unlockVault>>
type PlainExportKind = 'movements-csv' | 'accounts-csv' | 'json'

const money = formatCents
const signedMoney = (cents: number, currency?: string) =>
  cents > 0 ? `+${money(cents, currency)}` : money(cents, currency)
const pctFormatter = new Intl.NumberFormat('it-IT', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
})
const signedPct = (pct: number) => {
  const formatted = pctFormatter.format(Math.abs(pct))
  if (pct > 0) return `+${formatted}%`
  if (pct < 0) return `-${formatted}%`
  return `${formatted}%`
}
const field = (data: FormData, key: string) => String(data.get(key) ?? '').trim()
function downloadFile(filename: string, content: string, mimeType: string) {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
const plainExportLabels: Record<PlainExportKind, string> = {
  'movements-csv': 'CSV movimenti',
  'accounts-csv': 'CSV conti',
  json: 'JSON leggibile',
}
const PROVIDERS = ['ING', 'Revolut', 'American Express', 'Altro']

function currencyChangeNote(change: AccountCurrencyChange): string {
  const parts: string[] = []
  if (change.openingCents) parts.push('il saldo iniziale')
  if (change.movementCount)
    parts.push(change.movementCount === 1 ? '1 movimento' : `${change.movementCount} movimenti`)
  if (change.scheduleCount)
    parts.push(change.scheduleCount === 1 ? '1 ricorrenza' : `${change.scheduleCount} ricorrenze`)
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} e ${parts.at(-1)}` : parts[0]
  const example = (currency: string) => formatCents(10_000, currency)
  return `Gli importi non vengono convertiti: ${list} di questo conto restano con le stesse cifre nella nuova valuta. Per esempio ${example(change.from)} diventano ${example(change.to)}.`
}

function laterCheckNote({ date, balanceCents, effect }: LaterCheck, currency: string): string {
  const day = formatIsoDateIt(date)
  if (effect === 'kept') return `Il saldo al ${day} non cambia.`
  if (effect === 'restored')
    return `Il saldo al ${day} torna a ${money(balanceCents, currency)}, come verificato.`
  return `Il saldo al ${day} non coincide più con i ${money(balanceCents, currency)} verificati: ricontrolla quell’estratto.`
}

function currencyOptionsFor(code: string) {
  return SUPPORTED_CURRENCIES.some((opt) => opt.code === code)
    ? SUPPORTED_CURRENCIES
    : [{ code, label: code }, ...SUPPORTED_CURRENCIES]
}

function formatFxUpdatedLabel(updatedAt: string | undefined, today: string): string {
  if (!updatedAt) return 'Tasso non impostato'
  const isoDay = updatedAt.slice(0, 10)
  if (isoDay === today) return 'Aggiornato oggi'
  if (isValidIsoDate(isoDay)) return `Aggiornato il ${formatIsoDateIt(isoDay)}`
  return 'Aggiornato'
}

function formatInvestmentDetails(accounts: InvestmentAccountSummary[]): string {
  if (accounts.length === 0) return ''
  const uniqueDates = new Set(accounts.map((a) => a.asOf))
  if (uniqueDates.size === 1) {
    const names =
      accounts.length === 1
        ? accounts[0].label
        : `${accounts
            .slice(0, -1)
            .map((a) => a.label)
            .join(', ')} e ${accounts[accounts.length - 1].label}`
    return `${names} · al ${formatIsoDateIt(accounts[0].asOf)}`
  }
  return accounts.map((a) => `${a.label} al ${formatIsoDateIt(a.asOf)}`).join(' · ')
}
function formatTrendProvenance(netWorth: NetWorthSummary): string {
  const notes: string[] = []
  if (netWorth.trend.hasConstantInvestments) notes.push('investimenti')
  if (netWorth.trend.hasConstantSharedSpaces) notes.push('spazi condivisi')
  if (notes.length === 0) return 'Calcolato da movimenti registrati'
  return `Calcolato da movimenti registrati · ${notes.join(' e ')} al valore attuale`
}
function formatLiabilityDetail(netWorth: NetWorthSummary, accounts: readonly Account[]): string {
  const parts: string[] = []
  if (netWorth.liabilityAccountCount > 0) {
    const liabilityAccounts = accounts.filter((a) => getAccountClassification(a) === 'liability')
    const allCards =
      liabilityAccounts.length > 0 && liabilityAccounts.every((a) => a.subtype === 'credit_card')
    const noun = allCards
      ? netWorth.liabilityAccountCount === 1
        ? 'carta'
        : 'carte'
      : netWorth.liabilityAccountCount === 1
        ? 'conto'
        : 'conti'
    const providers =
      netWorth.liabilityAccountProviders.length > 0
        ? ` · ${netWorth.liabilityAccountProviders.join(', ')}`
        : ''
    parts.push(`${netWorth.liabilityAccountCount} ${noun}${providers}`)
  }
  if (netWorth.overdraftAccountCount > 0) {
    parts.push(
      netWorth.overdraftAccountCount === 1
        ? '1 conto in scoperto'
        : `${netWorth.overdraftAccountCount} conti in scoperto`,
    )
  }
  if (netWorth.negativeSharedSpaceCount > 0) {
    parts.push(
      netWorth.negativeSharedSpaceCount === 1
        ? '1 spazio condiviso da saldare'
        : `${netWorth.negativeSharedSpaceCount} spazi condivisi da saldare`,
    )
  }
  return parts.length > 0 ? parts.join(' · ') : 'Nessuna passività registrata'
}
function buildSparklineGeometry(points: readonly NetWorthTrendPoint[]) {
  const padX = 8
  const width = 260
  const topY = 8
  const bottomY = 58
  const baselineY = 64
  const spanX = width - padX * 2
  const values = points.map((p) => p.netWorthCents)
  const minVal = Math.min(...values)
  const maxVal = Math.max(...values)
  const range = maxVal - minVal
  const coords = points.map((p, idx) => {
    const x = points.length > 1 ? padX + (idx / (points.length - 1)) * spanX : width / 2
    const y =
      range === 0
        ? (topY + bottomY) / 2
        : bottomY - ((p.netWorthCents - minVal) / range) * (bottomY - topY)
    return { x: Number(x.toFixed(2)), y: Number(y.toFixed(2)) }
  })
  let linePath = `M ${coords[0].x} ${coords[0].y}`
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[Math.max(0, i - 1)]
    const p1 = coords[i]
    const p2 = coords[i + 1]
    const p3 = coords[Math.min(coords.length - 1, i + 2)]
    const cp1x = Number((p1.x + (p2.x - p0.x) / 6).toFixed(2))
    const cp1y = Number(
      Math.min(bottomY + 2, Math.max(topY - 2, p1.y + (p2.y - p0.y) / 6)).toFixed(2),
    )
    const cp2x = Number((p2.x - (p3.x - p1.x) / 6).toFixed(2))
    const cp2y = Number(
      Math.min(bottomY + 2, Math.max(topY - 2, p2.y - (p3.y - p1.y) / 6)).toFixed(2),
    )
    linePath += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p2.x} ${p2.y}`
  }
  const first = coords[0]
  const last = coords[coords.length - 1]
  const areaPath = `${linePath} L ${last.x} ${baselineY} L ${first.x} ${baselineY} Z`
  return { linePath, areaPath, last }
}
function NetWorthSparkline({ points }: { points: readonly NetWorthTrendPoint[] }) {
  const gradientId = useId()
  if (points.length < 2) {
    return (
      <div
        className="net-worth-trend-empty"
        aria-label="Andamento patrimonio non ancora disponibile"
      >
        <strong>Andamento mensile</strong>
        <span>Registra movimenti in almeno 2 mesi per visualizzare la tendenza.</span>
      </div>
    )
  }
  const { linePath, areaPath, last } = buildSparklineGeometry(points)
  return (
    <div className="net-worth-sparkline">
      <svg
        className="net-worth-sparkline-svg"
        viewBox="0 0 260 72"
        role="img"
        aria-label={`Andamento patrimonio ultimi ${points.length} mesi`}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#7BA08A" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#7BA08A" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <path d={areaPath} fill={`url(#${gradientId})`} />
        <path
          d={linePath}
          fill="none"
          stroke="#1F4D36"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx={last.x} cy={last.y} r="3" fill="#1F4D36" />
      </svg>
      <div className="net-worth-sparkline-months" aria-hidden="true">
        {points.map((point) => (
          <span key={point.month}>{point.label}</span>
        ))}
      </div>
    </div>
  )
}

function parseCentsField(
  value: string,
): { ok: true; value: number } | { ok: false; error: string } {
  try {
    return { ok: true, value: parseCents(value) }
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error ? err.message : 'Inserisci un importo con al massimo due decimali.',
    }
  }
}
function formatEditableEuros(cents: number): string {
  return (cents / 100).toFixed(2).replace('.', ',')
}
function parseStatementBalanceCents(
  value: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const cleaned = value.replace(/[€\s]/g, '')
  if (!cleaned) {
    return { ok: false, error: 'Inserisci il saldo dell’estratto conto.' }
  }
  let normalized = cleaned
  if (/^-?\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(cleaned)) {
    normalized = cleaned.replace(/\./g, '').replace(',', '.')
  } else if (/^-?\d{1,3}(?:,\d{3})+\.\d{1,2}$/.test(cleaned)) {
    normalized = cleaned.replace(/,/g, '')
  } else {
    normalized = cleaned.replace(',', '.')
  }
  if (!/^-?\d{1,9}(\.\d{1,2})?$/.test(normalized)) {
    return { ok: false, error: 'Inserisci un importo valido con al massimo due decimali.' }
  }
  return { ok: true, value: Math.round(Number(normalized) * 100) }
}

const movementKindLabels: Record<Movement['kind'], string> = {
  expense: 'Spesa',
  income: 'Entrata',
  transfer: 'Trasferimento',
  adjustment: 'Rettifica',
}

const accountFieldLabels: Record<string, string> = {
  name: 'Nome',
  opening: 'Saldo iniziale in EUR',
}

const movementFieldLabels: Record<string, string> = {
  target: 'Destinazione per trasferimenti',
  date: 'Data',
  label: 'Descrizione',
  amount: 'Importo in EUR',
  notes: 'Note (facoltative)',
}

export function PrivateLedger({
  page,
  vault,
  isDemo = false,
  saving,
  focusHeading,
  onFocusHandled,
  filters: controlledFilters,
  onFiltersChange,
  onLock,
  onExitDemo,
  onNavigate,
  onCommit,
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  onUndo,
  onRedo,
  statusNotice,
  statusError,
  onDismissStatus,
  copilotAvailable = false,
  copilotOpen = false,
  onToggleCopilot,
  onCloseCopilot,
}: {
  page: string
  vault: Vault
  isDemo?: boolean
  saving: boolean
  focusHeading?: boolean
  onFocusHandled?: () => void
  filters?: MovementFilters
  onFiltersChange?: (next: MovementFilters) => void
  onLock: () => void
  onExitDemo?: () => void
  onNavigate?: (page: string) => void
  onCommit: (next: Ledger, label: string) => Promise<void>
  canUndo: boolean
  canRedo: boolean
  undoLabel?: string
  redoLabel?: string
  onUndo: () => Promise<void>
  onRedo: () => Promise<void>
  statusNotice: string
  statusError: string
  onDismissStatus: () => void
  copilotAvailable?: boolean
  copilotOpen?: boolean
  onToggleCopilot?: () => void
  onCloseCopilot?: () => void
}) {
  const {
    busy: localBusy,
    error,
    errorSeq,
    clearError,
    run: guardRun,
  } = useAsyncGuard('Operazione non riuscita')
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [localNotice, setLocalNotice] = useState('')
  const [pendingPlainExport, setPendingPlainExport] = useState<PlainExportKind>()
  const [commitSeq, setCommitSeq] = useState(0)
  const copilotTriggerRef = useRef<HTMLButtonElement>(null)
  const [internalFilters, setInternalFilters] = useState<MovementFilters>(EMPTY_MOVEMENT_FILTERS)
  const filters = controlledFilters ?? internalFilters
  const [filterChangeCount, setFilterChangeCount] = useState(0)
  const [filterAnnouncement, setFilterAnnouncement] = useState({ text: '', seq: 0 })
  const [pendingRollback, setPendingRollback] = useState<{ batchId: string; key: string } | null>(
    null,
  )
  const restoreRollbackFocusIdRef = useRef<string | null>(null)
  const focusAfterRollbackRef = useRef(false)
  const rollbackButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const batchesHeadingRef = useRef<HTMLHeadingElement>(null)
  const statusRef = useRef<HTMLDivElement>(null)
  const [reconcilingAccountId, setReconcilingAccountId] = useState<string | null>(null)
  const [reconcileBalanceInput, setReconcileBalanceInput] = useState('')
  const [reconcileDateInput, setReconcileDateInput] = useState('')
  const [reconcileBalanceTyped, setReconcileBalanceTyped] = useState(false)
  const [reconcileError, setReconcileError] = useState('')
  const setFilters = onFiltersChange ?? setInternalFilters
  const [newProvider, setNewProvider] = useState('ING')
  const [newClassification, setNewClassification] = useState<AccountClassification>('asset')
  const [newSubtype, setNewSubtype] = useState<AccountSubtype>('checking')
  const [editClassification, setEditClassification] = useState<AccountClassification>('asset')
  const [editSubtype, setEditSubtype] = useState<AccountSubtype>('checking')
  const today = todayIsoDate()
  const [windowDays, setWindowDays] = useState<UpcomingWindowDays>(14)
  const [movementRecurring, setMovementRecurring] = useState(false)
  const [movementKind, setMovementKind] = useState<NewMovementKind>('expense')
  const [recFrequency, setRecFrequency] = useState<RecurringFrequency>('monthly')
  const [recDayOfMonth, setRecDayOfMonth] = useState(() => Number(today.slice(8, 10)) || 1)
  const [recWeekendShift, setRecWeekendShift] = useState<WeekendShift>('none')

  const [selectedBudgetMonth, setSelectedBudgetMonth] = useState('')

  // Inline editing & confirmation states
  const [createNotes, setCreateNotes] = useState('')
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null)
  const [editAccountCurrency, setEditAccountCurrency] = useState<string>(DEFAULT_CURRENCY)
  const [pendingCurrencyChange, setPendingCurrencyChange] = useState<AccountCurrencyChange>()
  const editAccountFormRef = useRef<HTMLFormElement>(null)
  const currencyConfirmedRef = useRef(false)
  const [newAccountCurrency, setNewAccountCurrency] = useState<string>(DEFAULT_CURRENCY)
  const [fxRateDrafts, setFxRateDrafts] = useState<Record<string, string>>({})
  const [fxRateError, setFxRateError] = useState('')
  const [deletingAccountId, setDeletingAccountId] = useState<string | null>(null)
  const [reassignTargetId, setReassignTargetId] = useState<string>('')

  const [newMovementAccountId, setNewMovementAccountId] = useState<string>('')
  const [editingMovementId, setEditingMovementId] = useState<string | null>(null)
  const [editMovementAccountId, setEditMovementAccountId] = useState<string>('')
  const [editMovementKind, setEditMovementKind] = useState<Movement['kind']>('expense')
  const [editNotes, setEditNotes] = useState('')
  const [editMovementTarget, setEditMovementTarget] = useState('')
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [bulkAccount, setBulkAccount] = useState('')
  const [bulkDate, setBulkDate] = useState('')
  const [bulkKind, setBulkKind] = useState<'' | 'expense' | 'income'>('')
  const [confirmingBulkDelete, setConfirmingBulkDelete] = useState(false)

  const [prevPage, setPrevPage] = useState(page)
  const accountErrors = useFieldErrors()
  const movementErrors = useFieldErrors()
  const editAccountErrors = useFieldErrors()
  const editMovementErrors = useFieldErrors()
  if (prevPage !== page) {
    setPrevPage(page)
    clearError()
    setPendingRollback(null)
    setReconcilingAccountId(null)
    setReconcileError('')
    setConfirmingBulkDelete(false)
    setLocalNotice('')
    setPendingPlainExport(undefined)
    setEditingAccountId(null)
    setDeletingAccountId(null)
    setEditingMovementId(null)
    setFxRateError('')
    accountErrors.clearErrors()
    movementErrors.clearErrors()
    editAccountErrors.clearAll()
    editMovementErrors.clearAll()
  }
  useFocusHandoff({
    targetRef: headingRef,
    ready: true,
    active: focusHeading,
    onHandled: onFocusHandled,
  })

  function updateFilter<K extends keyof MovementFilters>(key: K, value: MovementFilters[K]) {
    setConfirmingBulkDelete(false)
    setFilters({ ...filters, [key]: value })
  }
  function resetFilters() {
    setConfirmingBulkDelete(false)
    setFilters(EMPTY_MOVEMENT_FILTERS)
  }
  function setSelectedTags(tags: readonly string[]) {
    updateFilter('tags', tags)
  }
  function toggleTagFilter(tag: string) {
    const current = filters.tags ?? []
    setSelectedTags(
      current.includes(tag) ? current.filter((item) => item !== tag) : [...current, tag],
    )
  }
  function clearBulkSelection() {
    setSelectedIds(new Set())
    setBulkAccount('')
    setBulkDate('')
    setBulkKind('')
    setConfirmingBulkDelete(false)
  }

  const busy = localBusy || saving
  const ledger = vault.ledger
  const rollbackPreviews = useMemo(() => describeImportRollbacks(ledger), [ledger])
  if (
    pendingRollback &&
    rollbackPreviews.get(pendingRollback.batchId)?.key !== pendingRollback.key
  ) {
    setPendingRollback(null)
  }
  const batchCount = ledger.importBatches?.length ?? 0
  useEffect(() => {
    const targetId = restoreRollbackFocusIdRef.current
    if (!targetId || pendingRollback) return
    restoreRollbackFocusIdRef.current = null
    rollbackButtonRefs.current.get(targetId)?.focus()
  }, [pendingRollback])
  useEffect(() => {
    if (!focusAfterRollbackRef.current || pendingRollback) return
    focusAfterRollbackRef.current = false
    const target = batchesHeadingRef.current ?? statusRef.current
    target?.focus()
  }, [pendingRollback, batchCount])
  const accountNames = useMemo(() => buildAccountNames(ledger.accounts), [ledger.accounts])
  const accountCurrencies = useMemo(
    () => new Map(ledger.accounts.map((a) => [a.id, accountCurrency(a)])),
    [ledger.accounts],
  )
  const accountCurrencyById = (id: string) => accountCurrencies.get(id) ?? DEFAULT_CURRENCY
  const foreignCurrencies = useMemo(
    () =>
      [
        ...new Set(
          ledger.accounts.map((a) => accountCurrency(a)).filter((c) => c !== DEFAULT_CURRENCY),
        ),
      ].sort(),
    [ledger.accounts],
  )
  const hasForeignAccounts = foreignCurrencies.length > 0
  const accountOptionLabel = (a: Account) =>
    hasForeignAccounts ? `${a.name} (${accountCurrency(a)})` : a.name
  const activeNewMovementAccountId = ledger.accounts.some((a) => a.id === newMovementAccountId)
    ? newMovementAccountId
    : (ledger.accounts[0]?.id ?? '')
  const activeNewMovementCurrency = accountCurrencyById(activeNewMovementAccountId)
  const activeEditMovementCurrency = accountCurrencyById(editMovementAccountId)
  const dynamicAccountFieldLabels = useMemo(
    () => ({ ...accountFieldLabels, opening: `Saldo iniziale in ${newAccountCurrency}` }),
    [newAccountCurrency],
  )
  const dynamicMovementFieldLabels = useMemo(
    () => ({ ...movementFieldLabels, amount: `Importo in ${activeNewMovementCurrency}` }),
    [activeNewMovementCurrency],
  )
  const { totals: accountMovementTotals, counts: accountMovementCounts } = useMemo(
    () => buildAccountMovementStats(ledger.movements),
    [ledger.movements],
  )
  const transferPairs = useMemo(() => buildTransferPairMap(ledger.movements), [ledger.movements])
  const movementLinks = useMemo(() => indexMovementLinks(ledger), [ledger])
  const allTags = useMemo(() => collectLedgerTags(ledger.movements), [ledger.movements])
  const selectedTags = filters.tags
  const effectiveSelectedTags = useMemo(
    () => (selectedTags ? allTags.filter((tag) => selectedTags.includes(tag)) : []),
    [selectedTags, allTags],
  )
  const createNoteSuggestions = useMemo(
    () => buildTagSuggestions(createNotes, allTags),
    [createNotes, allTags],
  )
  const editNoteSuggestions = useMemo(
    () => buildTagSuggestions(editNotes, allTags),
    [editNotes, allTags],
  )
  const categories = useMemo(() => ledger.categories ?? [], [ledger.categories])
  const categoryMap = useMemo(() => buildCategoryMap(categories), [categories])
  const validCategoryIds = useMemo(() => new Set(categoryMap.keys()), [categoryMap])
  const effectiveCategoryFilter =
    page === 'Spese' &&
    filters.categoryId &&
    (filters.categoryId === UNCATEGORIZED_FILTER || validCategoryIds.has(filters.categoryId))
      ? filters.categoryId
      : ''
  const activeBudgetMonth = useMemo(
    () =>
      selectedBudgetMonth || getDefaultBudgetMonth(ledger.movements, filters.from, filters.through),
    [selectedBudgetMonth, ledger.movements, filters.from, filters.through],
  )
  const monthlyBreakdown = useMemo(
    () => computeMonthlyCategoryBreakdown(ledger, activeBudgetMonth),
    [ledger, activeBudgetMonth],
  )
  const spaceById = useMemo(() => new Map(ledger.spaces.map((s) => [s.id, s])), [ledger.spaces])
  const allSchedules = useMemo(() => getRecurringSchedules(ledger), [ledger])
  const accountScheduleCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const s of allSchedules) {
      if (s.scope !== 'personal') continue
      for (const id of new Set([s.account, s.targetAccount])) {
        if (id) counts.set(id, (counts.get(id) ?? 0) + 1)
      }
    }
    return counts
  }, [allSchedules])
  const dueSchedules = useMemo(
    () => deriveDueSchedules(allSchedules, today, windowDays),
    [allSchedules, today, windowDays],
  )
  const sharedDueSchedules = useMemo(
    () => deriveDueSchedules(allSchedules, today, windowDays, { scope: 'shared' }),
    [allSchedules, today, windowDays],
  )
  const {
    period,
    periodIncome,
    periodExpenses,
    periodNet,
    periodExpensesCurrency,
    unpricedCurrencies,
    sortedPeriod,
  } = useMemo(
    () =>
      derivePeriodMovements(ledger.movements, filters.from, filters.through, {
        query: filters.query,
        account: filters.account,
        kind: filters.kind,
        accountNames,
        categoryId: effectiveCategoryFilter,
        validCategoryIds,
        tags: effectiveSelectedTags,
        eur: ledger,
      }),
    [
      ledger,
      filters.from,
      filters.through,
      filters.query,
      filters.account,
      filters.kind,
      accountNames,
      effectiveCategoryFilter,
      validCategoryIds,
      effectiveSelectedTags,
    ],
  )
  useEffect(() => {
    if (filterChangeCount === 0) return
    const timer = window.setTimeout(() => {
      const text = `Uscite nel periodo ${formatCents(periodExpenses)} · ${period.length} movimenti`
      setFilterAnnouncement((prev) => ({ text, seq: prev.seq + 1 }))
    }, 350)
    return () => window.clearTimeout(timer)
  }, [filterChangeCount, filters.from, filters.through, periodExpenses, period.length])
  const effectiveSelectedIds = useMemo(
    () => pruneSelectedMovementIds(selectedIds, period),
    [selectedIds, period],
  )
  if (effectiveSelectedIds.size !== selectedIds.size) {
    setSelectedIds(effectiveSelectedIds)
    if (effectiveSelectedIds.size === 0) setConfirmingBulkDelete(false)
  }
  const filtersActive = hasActiveMovementFilters({
    ...filters,
    categoryId: effectiveCategoryFilter,
    tags: effectiveSelectedTags,
  })
  const selectedCount = effectiveSelectedIds.size
  const accountName = (id: string) => accountNames.get(id) ?? 'Conto'
  const balance = (id: string, opening: number) => opening + (accountMovementTotals.get(id) ?? 0)
  const netWorth = useMemo(
    () => computeNetWorth(ledger, accountMovementTotals, today),
    [ledger, accountMovementTotals, today],
  )
  const hasTrend = netWorth.trend.points.length >= 2 && netWorth.trend.momChangeCents !== null

  const movementResetKey = `${page}|${filters.from}|${filters.through}|${filters.query}|${filters.account}|${filters.kind}|${effectiveCategoryFilter}|${effectiveSelectedTags.join(',')}`
  const { visibleCount: visibleMovements, showMore: showMoreMovements } = useIncrementalPagination(
    movementResetKey,
    DEFAULT_PAGE_SIZE,
  )
  const movementsPage = paginateItems(sortedPeriod, visibleMovements)
  const visibleSelectedIds = useMemo(() => Array.from(effectiveSelectedIds), [effectiveSelectedIds])
  const visibleSelectedCount = movementsPage.items.reduce(
    (count, item) => count + (effectiveSelectedIds.has(item.id) ? 1 : 0),
    0,
  )
  const allVisibleSelected =
    movementsPage.items.length > 0 && visibleSelectedCount === movementsPage.items.length
  const someVisibleSelected = visibleSelectedCount > 0 && !allVisibleSelected
  const canLinkSelected = canLinkAsTransfer(ledger.movements, visibleSelectedIds)

  async function run(action: () => Promise<void>): Promise<boolean> {
    if (saving) return false
    setLocalNotice('')
    return guardRun(action)
  }

  function saveLedger(
    form: HTMLFormElement,
    label: string,
    update: (current: Ledger) => Ledger,
    onSuccess?: () => void,
  ) {
    void run(async () => {
      const next = update(vault.ledger)
      await onCommit(next, label)
      setCommitSeq((seq) => seq + 1)
      form.reset()
      onSuccess?.()
    })
  }
  function notifyLocal(message: string) {
    setLocalNotice(message)
    setCommitSeq((seq) => seq + 1)
  }
  function executePlainExport(kind: PlainExportKind) {
    if (kind === 'movements-csv') {
      downloadFile(
        'finance-tracker-movimenti.csv',
        exportMovementsCsv(ledger),
        'text/csv;charset=utf-8',
      )
      notifyLocal('CSV dei movimenti esportato in chiaro.')
    } else if (kind === 'accounts-csv') {
      downloadFile('finance-tracker-conti.csv', exportAccountsCsv(ledger), 'text/csv;charset=utf-8')
      notifyLocal('CSV dei conti esportato in chiaro.')
    } else {
      downloadFile(
        'finance-tracker-leggibile.json',
        exportReadableJson(ledger),
        'application/json;charset=utf-8',
      )
      notifyLocal('JSON leggibile dell’archivio esportato in chiaro.')
    }
    setPendingPlainExport(undefined)
  }
  function handleProviderChange(provider: string) {
    setNewProvider(provider)
    const defaults = defaultClassificationForProvider(provider)
    setNewClassification(defaults.classification)
    setNewSubtype(defaults.subtype)
  }

  function handleNewClassificationChange(classification: AccountClassification) {
    setNewClassification(classification)
    if (classification === 'liability' && (newSubtype === 'checking' || newSubtype === 'savings')) {
      setNewSubtype('credit_card')
    } else if (
      classification === 'asset' &&
      (newSubtype === 'credit_card' || newSubtype === 'loan')
    ) {
      setNewSubtype('checking')
    }
  }

  function startEditAccount(account: Account) {
    const classification = getAccountClassification(account)
    setDeletingAccountId(null)
    setEditingAccountId(account.id)
    setEditClassification(classification)
    setEditAccountCurrency(accountCurrency(account))
    setPendingCurrencyChange(undefined)
    setEditSubtype(account.subtype ?? (classification === 'liability' ? 'credit_card' : 'checking'))
  }

  function handleEditClassificationChange(classification: AccountClassification) {
    setEditClassification(classification)
    if (
      classification === 'liability' &&
      (editSubtype === 'checking' || editSubtype === 'savings')
    ) {
      setEditSubtype('credit_card')
    } else if (
      classification === 'asset' &&
      (editSubtype === 'credit_card' || editSubtype === 'loan')
    ) {
      setEditSubtype('checking')
    }
  }

  function handlePostSchedule(
    schedule: RecurringSchedule,
    amountCents: number,
    updateDefault: boolean,
  ) {
    void run(async () => {
      const result = postDueSchedule(vault.ledger, schedule.id, {
        amountCents,
        updateDefaultAmount: updateDefault,
      })
      if (!result.posted) {
        switch (result.reason) {
          case 'already-posted':
            throw new Error(
              `La scadenza «${schedule.label}» risulta già registrata per questo ciclo.`,
            )
          case 'missing-account':
            throw new Error(
              `Il conto collegato alla ricorrenza «${schedule.label}» non esiste più. Usa «Modifica» per selezionare un conto valido o elimina la ricorrenza.`,
            )
          case 'missing-target-account':
            throw new Error(
              `Il conto di destinazione della ricorrenza «${schedule.label}» non esiste più. Usa «Modifica» per selezionare un conto valido o elimina la ricorrenza.`,
            )
          case 'missing-space':
            throw new Error(
              `Lo spazio condiviso collegato alla ricorrenza «${schedule.label}» non esiste più. Elimina la ricorrenza o ricreala in uno spazio attivo.`,
            )
          case 'invalid-payer':
            throw new Error(
              `Chi paga «${schedule.label}» non è più identificabile nello spazio: elimina la ricorrenza e creala di nuovo.`,
            )
          case 'invalid-transfer':
            throw new Error(
              `Il trasferimento ricorrente «${schedule.label}» richiede due conti diversi. Usa «Modifica» per correggerlo.`,
            )
          case 'currency-mismatch':
            throw new Error(
              `Il trasferimento ricorrente «${schedule.label}» collega conti in valute diverse. Usa «Modifica» per scegliere conti nella stessa valuta.`,
            )
          case 'invalid-amount':
            throw new Error('Inserisci un importo positivo valido.')
          case 'paused':
            throw new Error(
              `La ricorrenza «${schedule.label}» è in pausa. Riattivala prima di registrarla.`,
            )
          default:
            throw new Error('Impossibile registrare la scadenza selezionata.')
        }
      }
      await onCommit(
        result.ledger,
        `Scadenza «${schedule.label}» registrata (${money(amountCents, schedule.scope === 'personal' ? accountCurrencyById(schedule.account) : undefined)}). Prossima scadenza: ${formatIsoDateIt(result.nextDueDate)}.`,
      )
    })
  }
  function handleSkipSchedule(schedule: RecurringSchedule) {
    void run(async () => {
      const next = skipDueSchedule(vault.ledger, schedule.id)
      const updated = getRecurringSchedules(next).find((s) => s.id === schedule.id)
      await onCommit(
        next,
        updated
          ? `Scadenza «${schedule.label}» saltata. Prossima scadenza: ${formatIsoDateIt(updated.nextDueDate)}.`
          : `Scadenza «${schedule.label}» saltata.`,
      )
    })
  }
  function handleTogglePauseSchedule(schedule: RecurringSchedule) {
    void run(async () => {
      const next = togglePauseSchedule(vault.ledger, schedule.id)
      await onCommit(
        next,
        schedule.paused
          ? `Ricorrenza «${schedule.label}» riattivata.`
          : `Ricorrenza «${schedule.label}» messa in pausa.`,
      )
    })
  }
  function handleDeleteSchedule(schedule: RecurringSchedule) {
    void run(async () => {
      const next = deleteSchedule(vault.ledger, schedule.id)
      await onCommit(next, `Ricorrenza «${schedule.label}» eliminata.`)
    })
  }

  function renderSpaceSchedules(spaceId: string) {
    const spaceSchedules = allSchedules.filter((s) => s.scope === 'shared' && s.spaceId === spaceId)
    if (spaceSchedules.length === 0) return null
    const dueStatus = new Map(
      deriveDueSchedules(spaceSchedules, today, windowDays, { scope: 'shared', spaceId }).map(
        (item) => [item.schedule.id, item.status],
      ),
    )
    return (
      <div className="space-recurring-block">
        <h3>
          <Icon name="repeat" size={15} /> Spese ricorrenti dello spazio
        </h3>
        {spaceSchedules.map((schedule) => (
          <RecurringScheduleRow
            key={schedule.id}
            schedule={schedule}
            status={dueStatus.get(schedule.id)}
            today={today}
            accounts={ledger.accounts}
            accountName={accountName}
            spaceById={spaceById}
            money={money}
            signedMoney={signedMoney}
            busy={busy}
            onUpdate={handleUpdateSchedule}
            onPost={handlePostSchedule}
            onSkip={handleSkipSchedule}
            onTogglePause={handleTogglePauseSchedule}
            onDelete={handleDeleteSchedule}
          />
        ))}
      </div>
    )
  }

  function saveLedgerState(
    update: (current: Ledger) => Ledger,
    noticeText = 'Salvato nell’archivio privato.',
    onSuccess?: () => void,
  ) {
    mutate(noticeText, update, onSuccess)
  }
  function handleUpdateSchedule(
    schedule: RecurringSchedule,
    updates: UpdateScheduleInput,
    onSuccess: () => void,
  ) {
    void run(async () => {
      const result = updateSchedule(vault.ledger, schedule.id, updates)
      if (!result.ok) {
        throw new Error(result.error)
      }
      await onCommit(
        result.ledger,
        `Ricorrenza «${result.schedule.label}» salvata (prossima scadenza: ${formatIsoDateIt(result.schedule.nextDueDate)}).`,
      )
      onSuccess()
    })
  }

  // Shows a failed save next to the edited row instead of in the page banner.
  function commitInline(
    label: string,
    update: (current: Ledger) => Ledger,
    onSuccess: () => void,
    onError: (message: string) => void,
  ) {
    void run(async () => {
      try {
        const next = update(vault.ledger)
        await onCommit(next, label)
      } catch (err) {
        onError(err instanceof Error ? err.message : 'Operazione non riuscita')
        return
      }
      setCommitSeq((seq) => seq + 1)
      onSuccess()
    })
  }

  function mutate(label: string, update: (current: Ledger) => Ledger, onSuccess?: () => void) {
    void run(async () => {
      const next = update(vault.ledger)
      await onCommit(next, label)
      setCommitSeq((seq) => seq + 1)
      onSuccess?.()
    })
  }

  function toggleMovementSelection(id: string) {
    setConfirmingBulkDelete(false)
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleSelectAll() {
    setConfirmingBulkDelete(false)
    setSelectedIds((current) => {
      const next = new Set(current)
      if (allVisibleSelected) {
        for (const item of movementsPage.items) next.delete(item.id)
      } else {
        for (const item of movementsPage.items) next.add(item.id)
      }
      return next
    })
  }

  const displayError = error || statusError || ''
  const displayNotice = localNotice || statusNotice || ''
  // On the profile page local notices report exports, which undo does not revert.
  const noticeOffersUndo = !(localNotice && page === 'Profilo')
  const showCopilot = copilotAvailable && page !== 'Profilo'
  function handleCloseCopilot() {
    onCloseCopilot?.()
    copilotTriggerRef.current?.focus()
  }

  async function updateLedgerDirect(
    update: (current: Ledger) => Ledger,
    noticeMessage: string,
  ): Promise<void> {
    await run(async () => {
      const next = update(vault.ledger)
      if (next !== vault.ledger) {
        await onCommit(next, noticeMessage)
        setCommitSeq((seq) => seq + 1)
      }
    })
  }
  return (
    <div className="investment private-ledger">
      <header className="topbar">
        <div>
          <h1 ref={headingRef} tabIndex={-1}>
            {page}
          </h1>
          <p>
            {isDemo
              ? 'Modalità esempio · dati in memoria non salvati'
              : nativeStorage
                ? 'Archivio cifrato nel database locale del dispositivo'
                : 'Archivio personale cifrato su questo browser'}
          </p>
        </div>
        <div className="ledger-header-actions">
          {showCopilot && onToggleCopilot && (
            <LocalCopilotTrigger
              open={copilotOpen}
              onToggle={onToggleCopilot}
              buttonRef={copilotTriggerRef}
            />
          )}
          <button
            type="button"
            className="quiet-button"
            disabled={busy || !canUndo}
            onClick={() => void onUndo()}
            title={undoLabel ? `Annulla: ${undoLabel} (Ctrl/Cmd+Z)` : 'Annulla (Ctrl/Cmd+Z)'}
          >
            Annulla
          </button>
          <button
            type="button"
            className="quiet-button"
            disabled={busy || !canRedo}
            onClick={() => void onRedo()}
            title={
              redoLabel
                ? `Ripristina: ${redoLabel} (Ctrl/Cmd+Shift+Z)`
                : 'Ripristina (Ctrl/Cmd+Shift+Z)'
            }
          >
            Ripristina
          </button>
          <button
            type="button"
            className="quiet-button lock-archive-button"
            disabled={busy}
            onClick={isDemo && onExitDemo ? onExitDemo : onLock}
          >
            {isDemo ? (
              'Esci dall’esempio'
            ) : (
              <>
                <svg
                  aria-hidden="true"
                  className="button-icon"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="4" y="10" width="16" height="11" rx="2" />
                  <path d="M8 10V7a4 4 0 0 1 8 0v3M12 15v2" />
                </svg>
                <span>Blocca archivio</span>
              </>
            )}
          </button>
        </div>
      </header>

      {isDemo && (
        <div className="demo-banner">
          <p>
            <strong>Modalità esempio</strong> · Stai esplorando dati sintetici in memoria. Nessuna
            modifica viene salvata sul dispositivo.
          </p>
          {onExitDemo && (
            <button type="button" className="demo-banner-cta" disabled={busy} onClick={onExitDemo}>
              Crea il tuo archivio
            </button>
          )}
        </div>
      )}

      <LiveStatus
        politeness="assertive"
        visuallyHidden
        message={displayError}
        announcementKey={errorSeq}
      />
      <LiveStatus
        politeness="polite"
        visuallyHidden
        message={displayNotice}
        announcementKey={commitSeq}
      />

      {displayError && (
        <div className="status-banner status-error">
          <span>{displayError}</span>
          <button
            type="button"
            className="quiet-button"
            onClick={() => {
              clearError()
              onDismissStatus()
            }}
          >
            Chiudi
          </button>
        </div>
      )}

      {displayNotice && (
        <div ref={statusRef} tabIndex={-1} className="status-banner status-notice">
          <span>{displayNotice}</span>
          <div className="status-banner-actions">
            {noticeOffersUndo && canUndo && (
              <button
                type="button"
                className="quiet-button"
                disabled={busy}
                onClick={() => void onUndo()}
              >
                Annulla
              </button>
            )}
            {noticeOffersUndo && canRedo && (
              <button
                type="button"
                className="quiet-button"
                disabled={busy}
                onClick={() => void onRedo()}
              >
                Ripristina
              </button>
            )}
            <button
              type="button"
              className="quiet-button"
              onClick={() => {
                setLocalNotice('')
                onDismissStatus()
              }}
            >
              Chiudi
            </button>
          </div>
        </div>
      )}

      <>
        {page === 'Panoramica' && (
          <section
            className="panel investment-panel net-worth-card"
            aria-label="Patrimonio netto totale"
          >
            <div className="net-worth-top">
              <div className="net-worth-header">
                <h2 className="net-worth-label">Patrimonio netto totale</h2>
                <strong className="net-worth-total">{money(netWorth.totalNetWorthCents)}</strong>
                {hasTrend && netWorth.trend.momChangeCents !== null && (
                  <p
                    className={`net-worth-delta${netWorth.trend.momChangeCents > 0 ? ' positive' : netWorth.trend.momChangeCents < 0 ? ' negative' : ''}`}
                  >
                    <span>
                      {signedMoney(netWorth.trend.momChangeCents)}
                      {netWorth.trend.momChangePct !== null
                        ? ` (${signedPct(netWorth.trend.momChangePct)})`
                        : ''}
                    </span>
                    <span className="net-worth-delta-period">rispetto al mese scorso</span>
                  </p>
                )}
                <p className="net-worth-subtitle">
                  {hasTrend
                    ? formatTrendProvenance(netWorth)
                    : 'Aggiornato da conti, investimenti e spazi condivisi'}
                </p>
              </div>
              <div className="net-worth-sparkline-wrap">
                <NetWorthSparkline points={netWorth.trend.points} />
              </div>
            </div>
            <AllocationBar
              className="net-worth-bar"
              labelPrefix={
                netWorth.allocation.liabilitiesPct > 0
                  ? 'Ripartizione attività e passività'
                  : undefined
              }
              segments={[
                {
                  id: 'bank',
                  label: 'Liquidità conti',
                  pct: netWorth.allocation.bankPct,
                  formattedAmount: money(netWorth.bankCashCents),
                  color: 'var(--bar-seg-bank)',
                  className: 'net-worth-segment-bank',
                },
                {
                  id: 'investments',
                  label: 'Investimenti',
                  pct: netWorth.allocation.investmentsPct,
                  formattedAmount: money(netWorth.investmentsCents),
                  color: 'var(--bar-seg-investments)',
                  className: 'net-worth-segment-investments',
                },
                {
                  id: 'shared',
                  label: 'Spazi condivisi',
                  pct: netWorth.allocation.sharedPct,
                  formattedAmount: signedMoney(netWorth.sharedAssetsCents),
                  color: 'var(--bar-seg-shared)',
                  className: 'net-worth-segment-shared',
                },
                {
                  id: 'liabilities',
                  label: 'Passività',
                  pct: netWorth.allocation.liabilitiesPct,
                  formattedAmount: money(-netWorth.liabilitiesCents),
                  color: 'var(--bar-seg-liabilities)',
                  className: 'net-worth-segment-liabilities',
                },
              ]}
            />
            <div className="net-worth-breakdown">
              <div className="net-worth-assets-zone">
                <p className="net-worth-zone-label">
                  Attività · {money(netWorth.totalAssetsCents)}
                </p>
                <div className="net-worth-assets-grid">
                  <div className="net-worth-pillar">
                    <div className="net-worth-pillar-head">
                      <h3>
                        <span
                          className="net-worth-swatch net-worth-swatch-bank"
                          aria-hidden="true"
                        />
                        <span>Liquidità conti</span>
                      </h3>
                      <span className="net-worth-pillar-pct">
                        {formatAllocationPct(netWorth.allocation.bankPct)}
                      </span>
                    </div>
                    <strong className="net-worth-pillar-value">
                      {money(netWorth.bankCashCents)}
                    </strong>
                    <p className="net-worth-pillar-detail">
                      {netWorth.assetAccountCount > 0 ? (
                        `${netWorth.assetAccountCount} ${netWorth.assetAccountCount === 1 ? 'conto' : 'conti'}${netWorth.assetAccountProviders.length > 0 ? ` · ${netWorth.assetAccountProviders.join(', ')}` : ''}${netWorth.convertedAccountCount > 0 ? ' · convertiti in EUR' : ''}`
                      ) : (
                        <>
                          Nessun conto attivo ·{' '}
                          {onNavigate ? (
                            <button
                              type="button"
                              className="inline-nav-link"
                              onClick={() => onNavigate('Conti')}
                            >
                              Aggiungi in Conti
                            </button>
                          ) : (
                            'aggiungi in Conti'
                          )}
                        </>
                      )}
                    </p>
                  </div>
                  <div className="net-worth-pillar">
                    <div className="net-worth-pillar-head">
                      <h3>
                        <span
                          className="net-worth-swatch net-worth-swatch-investments"
                          aria-hidden="true"
                        />
                        <span>Investimenti</span>
                      </h3>
                      <span className="net-worth-pillar-pct">
                        {formatAllocationPct(netWorth.allocation.investmentsPct)}
                      </span>
                    </div>
                    <strong className="net-worth-pillar-value">
                      {money(netWorth.investmentsCents)}
                    </strong>
                    <p className="net-worth-pillar-detail">
                      {netWorth.hasPortfolio ? (
                        formatInvestmentDetails(netWorth.investmentAccounts)
                      ) : (
                        <>
                          Nessun rapporto importato ·{' '}
                          {onNavigate ? (
                            <button
                              type="button"
                              className="inline-nav-link"
                              onClick={() => onNavigate('Portafoglio')}
                            >
                              Importa in Portafoglio
                            </button>
                          ) : (
                            'importa in Portafoglio'
                          )}
                        </>
                      )}
                    </p>
                  </div>
                  <div className="net-worth-pillar">
                    <div className="net-worth-pillar-head">
                      <h3>
                        <span
                          className="net-worth-swatch net-worth-swatch-shared"
                          aria-hidden="true"
                        />
                        <span>Spazi condivisi</span>
                      </h3>
                      <span className="net-worth-pillar-pct">
                        {formatAllocationPct(netWorth.allocation.sharedPct)}
                      </span>
                    </div>
                    <strong
                      className={`net-worth-pillar-value${netWorth.sharedAssetsCents > 0 ? ' positive' : ''}`}
                    >
                      {netWorth.sharedAssetsCents > 0
                        ? `+${money(netWorth.sharedAssetsCents)}`
                        : money(0)}
                    </strong>
                    <p className="net-worth-pillar-detail">
                      {netWorth.sharedSpaceCount > 0 ? (
                        `${netWorth.sharedSpaceCount} ${netWorth.sharedSpaceCount === 1 ? 'spazio attivo' : 'spazi attivi'}${netWorth.sharedLiabilitiesCents > 0 ? ' · saldo negativo in Passività' : ''}`
                      ) : (
                        <>
                          Nessuno spazio attivo ·{' '}
                          {onNavigate ? (
                            <button
                              type="button"
                              className="inline-nav-link"
                              onClick={() => onNavigate('Condivisi')}
                            >
                              Crea in Condivisi
                            </button>
                          ) : (
                            'crea in Condivisi'
                          )}
                        </>
                      )}
                    </p>
                  </div>
                </div>
              </div>
              <div className="net-worth-liabilities-zone">
                <div
                  className={`net-worth-liabilities-box${netWorth.liabilitiesCents === 0 ? ' is-zero' : ''}`}
                >
                  <h3>
                    <span
                      className="net-worth-swatch net-worth-swatch-liabilities"
                      aria-hidden="true"
                    />
                    Passività
                  </h3>
                  <strong className="net-worth-liabilities-value">
                    {netWorth.liabilitiesCents > 0 ? money(-netWorth.liabilitiesCents) : money(0)}
                  </strong>
                  <p className="net-worth-pillar-detail">
                    {formatLiabilityDetail(netWorth, ledger.accounts)}
                  </p>
                </div>
                {netWorth.offAccountSettlementCents !== 0 && (
                  <p className="net-worth-pillar-detail">
                    Rimborsi fuori dai conti, inclusi nel totale:{' '}
                    {signedMoney(netWorth.offAccountSettlementCents)}
                  </p>
                )}
              </div>
            </div>
            {netWorth.unpricedAccounts.length > 0 && (
              <div className="net-worth-fx-warning">
                <p>
                  Tasso di cambio verso EUR mancante per{' '}
                  <strong>{netWorth.unpricedCurrencies.join(', ')}</strong>:{' '}
                  {netWorth.unpricedAccounts.length === 1
                    ? `il conto «${netWorth.unpricedAccounts[0].accountName}» è escluso dal totale EUR.`
                    : `${netWorth.unpricedAccounts.length} conti in valuta estera sono esclusi dal totale EUR.`}
                </p>
                {onNavigate && (
                  <button
                    type="button"
                    className="quiet-button"
                    onClick={() => onNavigate('Conti')}
                  >
                    Imposta tassi in Conti
                  </button>
                )}
              </div>
            )}
          </section>
        )}
        {page === 'Panoramica' && (
          <UpcomingSchedulesPanel
            dueItems={dueSchedules}
            allSchedules={allSchedules}
            windowDays={windowDays}
            onWindowDaysChange={setWindowDays}
            today={today}
            accounts={ledger.accounts}
            accountName={accountName}
            categoryMap={categoryMap}
            spaceById={spaceById}
            money={money}
            signedMoney={signedMoney}
            busy={busy}
            compact
            onNavigateSpese={onNavigate ? () => onNavigate('Spese') : undefined}
            onPost={handlePostSchedule}
            onSkip={handleSkipSchedule}
            onTogglePause={handleTogglePauseSchedule}
            onDelete={handleDeleteSchedule}
          />
        )}
        {(page === 'Conti' || page === 'Panoramica') && (
          <div className="investment-accounts">
            {ledger.accounts.map((a) => {
              const currentBalance = balance(a.id, a.opening)
              const classification = getAccountClassification(a)
              const isLiability = classification === 'liability'
              const cur = accountCurrency(a)
              const converted =
                cur !== DEFAULT_CURRENCY
                  ? convertCentsToEur(currentBalance, cur, ledger.fxRatesToEur)
                  : null
              const movementCount = accountMovementCounts.get(a.id) ?? 0
              const scheduleCount = accountScheduleCounts.get(a.id) ?? 0
              const otherAccounts = ledger.accounts.filter(
                (other) => other.id !== a.id && accountCurrency(other) === accountCurrency(a),
              )
              const isEditing = editingAccountId === a.id
              const isDeleting = deletingAccountId === a.id
              const isReconciling = page === 'Conti' && reconcilingAccountId === a.id
              const parsedStatement = isReconciling
                ? parseStatementBalanceCents(reconcileBalanceInput)
                : null
              const statementBalance =
                isReconciling && reconcileDateInput
                  ? accountBalanceAt(ledger, a.id, reconcileDateInput)
                  : currentBalance
              const liveDiff =
                parsedStatement && parsedStatement.ok
                  ? parsedStatement.value - statementBalance
                  : null
              const laterVerified =
                isReconciling && reconcileDateInput && liveDiff
                  ? laterCheck(ledger, a.id, reconcileDateInput, liveDiff)
                  : null
              const providerOptions = PROVIDERS.includes(a.provider)
                ? PROVIDERS
                : [a.provider, ...PROVIDERS]
              const linkedSummaryParts: string[] = []
              if (movementCount > 0) {
                linkedSummaryParts.push(
                  `${movementCount} ${movementCount === 1 ? 'movimento collegato' : 'movimenti collegati'}`,
                )
              }
              if (scheduleCount > 0) {
                linkedSummaryParts.push(
                  `${scheduleCount} ${scheduleCount === 1 ? 'ricorrenza collegata' : 'ricorrenze collegate'}`,
                )
              }
              const cascadeParts: string[] = []
              if (movementCount > 0) {
                cascadeParts.push(
                  `${movementCount} ${movementCount === 1 ? 'movimento' : 'movimenti'}`,
                )
              }
              if (scheduleCount > 0) {
                cascadeParts.push(
                  `${scheduleCount} ${scheduleCount === 1 ? 'ricorrenza' : 'ricorrenze'}`,
                )
              }
              return (
                <article className="panel investment-panel account-card" key={a.id}>
                  {isEditing ? (
                    <form
                      noValidate
                      className="inline-edit-form"
                      ref={editAccountFormRef}
                      onSubmit={(event) => {
                        event.preventDefault()
                        const currencyConfirmed = currencyConfirmedRef.current
                        currencyConfirmedRef.current = false
                        const d = new FormData(event.currentTarget)
                        const name = field(d, 'name')
                        const parsedOpening = parseCentsField(field(d, 'opening'))
                        const nextErrors: FieldErrors = {}
                        if (!name) nextErrors.name = 'Inserisci un nome per il conto.'
                        if (!parsedOpening.ok) nextErrors.opening = parsedOpening.error
                        if (Object.keys(nextErrors).length > 0) {
                          clearError()
                          editAccountErrors.setErrors(nextErrors)
                          queueMicrotask(() => editAccountErrors.focusFirstInvalid(nextErrors))
                          return
                        }
                        const opening = parsedOpening.ok ? parsedOpening.value : 0
                        editAccountErrors.clearAll()
                        if (!currencyConfirmed) {
                          try {
                            const change = accountCurrencyChange(ledger, a.id, editAccountCurrency)
                            setPendingCurrencyChange(change)
                            if (change) return
                          } catch (err) {
                            editAccountErrors.setOperationalError(
                              err instanceof Error ? err.message : 'Operazione non riuscita',
                            )
                            return
                          }
                        }
                        commitInline(
                          `Conto "${a.name}" aggiornato.`,
                          (current) =>
                            updateAccount(current, a.id, {
                              name,
                              provider: field(d, 'provider'),
                              opening,
                              classification: editClassification,
                              currency: editAccountCurrency,
                              subtype: editSubtype,
                            }),
                          () => {
                            editAccountErrors.clearAll()
                            setEditingAccountId(null)
                          },
                          editAccountErrors.setOperationalError,
                        )
                      }}
                    >
                      <LiveStatus
                        message={editAccountErrors.operationalError}
                        politeness="assertive"
                        className="operational-alert"
                      />
                      <FormField
                        compact
                        label="Istituto"
                        id={editAccountErrors.fieldId('provider')}
                      >
                        {(props) => (
                          <select {...props} name="provider" defaultValue={a.provider}>
                            {providerOptions.map((p) => (
                              <option key={p} value={p}>
                                {p}
                              </option>
                            ))}
                          </select>
                        )}
                      </FormField>
                      <FormField
                        compact
                        label="Classificazione"
                        id={editAccountErrors.fieldId('classification')}
                      >
                        {(props) => (
                          <select
                            {...props}
                            name="classification"
                            value={editClassification}
                            onChange={(e) =>
                              handleEditClassificationChange(
                                e.target.value as AccountClassification,
                              )
                            }
                          >
                            <option value="asset">Attività</option>
                            <option value="liability">Passività</option>
                          </select>
                        )}
                      </FormField>
                      <FormField compact label="Tipo" id={editAccountErrors.fieldId('subtype')}>
                        {(props) => (
                          <select
                            {...props}
                            name="subtype"
                            value={editSubtype}
                            onChange={(e) => setEditSubtype(e.target.value as AccountSubtype)}
                          >
                            <option value="checking">Conto corrente</option>
                            <option value="savings">Conto deposito</option>
                            <option value="credit_card">Carta di credito</option>
                            <option value="loan">Prestito / Mutuo</option>
                            <option value="other">Altro</option>
                          </select>
                        )}
                      </FormField>
                      <FormField compact label="Valuta" id={editAccountErrors.fieldId('currency')}>
                        {(props) => (
                          <select
                            {...props}
                            name="currency"
                            value={editAccountCurrency}
                            onChange={(e) => {
                              setEditAccountCurrency(e.target.value)
                              setPendingCurrencyChange(undefined)
                            }}
                          >
                            {currencyOptionsFor(editAccountCurrency).map((opt) => (
                              <option key={opt.code} value={opt.code}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        )}
                      </FormField>
                      <FormField
                        compact
                        label="Nome"
                        id={editAccountErrors.fieldId('name')}
                        error={editAccountErrors.errors.name}
                      >
                        {(props) => (
                          <input
                            {...props}
                            name="name"
                            defaultValue={a.name}
                            required
                            maxLength={80}
                            onChange={() => editAccountErrors.clearField('name')}
                          />
                        )}
                      </FormField>
                      <FormField
                        compact
                        label={`Saldo iniziale in ${editAccountCurrency}`}
                        id={editAccountErrors.fieldId('opening')}
                        error={editAccountErrors.errors.opening}
                      >
                        {(props) => (
                          <>
                            <input
                              {...props}
                              name="opening"
                              defaultValue={formatCentsInput(a.opening)}
                              required
                              inputMode="decimal"
                              onChange={() => editAccountErrors.clearField('opening')}
                            />
                            {editClassification === 'liability' && (
                              <p className="account-opening-hint">
                                Per un debito esistente inserisci un valore negativo (es. -1920).
                              </p>
                            )}
                          </>
                        )}
                      </FormField>
                      {pendingCurrencyChange ? (
                        <DestructiveConfirm
                          title={`Cambiare la valuta da ${pendingCurrencyChange.from} a ${pendingCurrencyChange.to}?`}
                          description={<p>{currencyChangeNote(pendingCurrencyChange)}</p>}
                          confirmLabel={`Cambia in ${pendingCurrencyChange.to}`}
                          cancelLabel={`Mantieni ${pendingCurrencyChange.from}`}
                          busy={busy}
                          onCancel={() => {
                            setEditAccountCurrency(pendingCurrencyChange.from)
                            setPendingCurrencyChange(undefined)
                          }}
                          onConfirm={() => {
                            currencyConfirmedRef.current = true
                            editAccountFormRef.current?.requestSubmit()
                          }}
                        />
                      ) : (
                        <div className="inline-actions">
                          <button className="connect" disabled={busy}>
                            Salva
                          </button>
                          <button
                            type="button"
                            className="quiet-button"
                            disabled={busy}
                            onClick={() => {
                              editAccountErrors.clearAll()
                              setEditingAccountId(null)
                            }}
                          >
                            Annulla
                          </button>
                        </div>
                      )}
                    </form>
                  ) : (
                    <>
                      <div className="card-header">
                        <h2>{a.name}</h2>
                        <div className="inline-actions">
                          {page === 'Conti' && (
                            <button
                              type="button"
                              className="quiet-button reconcile-trigger"
                              disabled={busy}
                              aria-expanded={isReconciling}
                              onClick={() => {
                                setEditingAccountId(null)
                                setDeletingAccountId(null)
                                if (isReconciling) {
                                  setReconcilingAccountId(null)
                                  setReconcileError('')
                                } else {
                                  setReconcilingAccountId(a.id)
                                  setReconcileBalanceInput(
                                    formatEditableEuros(
                                      accountBalanceAt(ledger, a.id, todayIsoDate()),
                                    ),
                                  )
                                  setReconcileBalanceTyped(false)
                                  setReconcileDateInput(todayIsoDate())
                                  setReconcileError('')
                                }
                              }}
                            >
                              Riconcilia saldo
                            </button>
                          )}
                          <button
                            type="button"
                            className="quiet-button"
                            disabled={busy}
                            onClick={() => {
                              editAccountErrors.clearAll()
                              setReconcilingAccountId(null)
                              setReconcileError('')
                              startEditAccount(a)
                            }}
                          >
                            Modifica
                          </button>
                          <button
                            type="button"
                            className="quiet-button danger-button"
                            disabled={busy}
                            onClick={() => {
                              setReconcilingAccountId(null)
                              setReconcileError('')
                              if (movementCount === 0 && scheduleCount === 0) {
                                mutate(`Conto "${a.name}" eliminato.`, (current) =>
                                  deleteAccount(current, a.id, { mode: 'empty' }),
                                )
                              } else {
                                editAccountErrors.clearAll()
                                setEditingAccountId(null)
                                setDeletingAccountId(a.id)
                                setReassignTargetId(otherAccounts[0]?.id ?? '')
                              }
                            }}
                          >
                            Elimina
                          </button>
                        </div>
                      </div>
                      <strong
                        className={`investment-total${isLiability || currentBalance < 0 ? ' negative' : ''}`}
                      >
                        {money(currentBalance, cur)}
                      </strong>
                      {cur !== DEFAULT_CURRENCY &&
                        (converted ? (
                          <p className="account-eur-equivalent">
                            ≈ {money(converted.eurCents)} (1 {cur} = {formatFxRate(converted.rate)}{' '}
                            EUR)
                          </p>
                        ) : (
                          <p className="account-fx-missing">
                            Tasso {cur} → EUR mancante · escluso dal totale EUR
                          </p>
                        ))}
                      <p
                        className={`account-card-meta${isLiability ? ' account-meta-liability' : ''}`}
                      >
                        {a.provider}
                        {a.subtype ? ` · ${ACCOUNT_SUBTYPE_LABELS[a.subtype]}` : ''} ·{' '}
                        {ACCOUNT_CLASSIFICATION_LABELS[classification]} · {cur} · {movementCount}{' '}
                        {movementCount === 1 ? 'movimento' : 'movimenti'}
                        {scheduleCount > 0
                          ? ` · ${scheduleCount} ${scheduleCount === 1 ? 'ricorrenza' : 'ricorrenze'}`
                          : ''}
                        {' · '}saldo iniziale {money(a.opening, cur)}
                        {a.lastReconciledAt && (
                          <>
                            {' '}
                            ·{' '}
                            <span className="reconcile-verified">
                              Verificato il {formatIsoDateIt(a.lastReconciledAt)}
                              {isVerifiedBalanceOutdated(ledger, a)
                                ? ' · poi modificato, da ricontrollare'
                                : ''}
                            </span>
                          </>
                        )}
                      </p>
                      {isReconciling && (
                        <div className="reconcile-strip">
                          <form
                            className="reconcile-form"
                            noValidate
                            onSubmit={(event) => {
                              event.preventDefault()
                              const parsed = parseStatementBalanceCents(reconcileBalanceInput)
                              if (!parsed.ok) {
                                setReconcileError(parsed.error)
                                return
                              }
                              if (!reconcileDateInput) {
                                setReconcileError('Seleziona la data dell’estratto conto.')
                                return
                              }
                              setReconcileError('')
                              void run(async () => {
                                const {
                                  ledger: next,
                                  diffCents,
                                  later,
                                } = reconcileAccountBalance(vault.ledger, {
                                  accountId: a.id,
                                  statementBalanceCents: parsed.value,
                                  statementDate: reconcileDateInput,
                                })
                                const label =
                                  diffCents === 0
                                    ? `Saldo di ${a.name} verificato al ${formatIsoDateIt(reconcileDateInput)}.`
                                    : `Saldo di ${a.name} riconciliato con rettifica di ${signedMoney(diffCents, cur)}.${later ? ` ${laterCheckNote(later, cur)}` : ''}`
                                await onCommit(next, label)
                                setCommitSeq((seq) => seq + 1)
                                setReconcilingAccountId(null)
                              })
                            }}
                          >
                            <label className="reconcile-field">
                              <span>
                                Saldo estratto conto ({cur === DEFAULT_CURRENCY ? '€' : cur})
                              </span>
                              <input
                                type="text"
                                inputMode="decimal"
                                name="statementBalance"
                                value={reconcileBalanceInput}
                                disabled={busy}
                                onChange={(e) => {
                                  setReconcileBalanceInput(e.target.value)
                                  setReconcileBalanceTyped(true)
                                  if (reconcileError) setReconcileError('')
                                }}
                              />
                            </label>
                            <label className="reconcile-field">
                              <span>Data estratto</span>
                              <input
                                type="date"
                                name="statementDate"
                                value={reconcileDateInput}
                                disabled={busy}
                                onChange={(e) => {
                                  const date = e.target.value
                                  setReconcileDateInput(date)
                                  // Until a balance is typed, the proposed one follows the statement date.
                                  if (date && !reconcileBalanceTyped) {
                                    setReconcileBalanceInput(
                                      formatEditableEuros(accountBalanceAt(ledger, a.id, date)),
                                    )
                                  }
                                  if (reconcileError) setReconcileError('')
                                }}
                              />
                            </label>
                            <div className="reconcile-diff-slot" aria-live="polite">
                              {liveDiff !== null && (
                                <span
                                  className={`reconcile-diff${liveDiff === 0 ? ' is-zero' : liveDiff < 0 ? ' negative' : ' positive'}`}
                                >
                                  Differenza: {signedMoney(liveDiff, cur)}
                                </span>
                              )}
                              {laterVerified && (
                                <small> {laterCheckNote(laterVerified, cur)}</small>
                              )}
                            </div>
                            <div className="reconcile-actions">
                              <button type="submit" className="connect" disabled={busy}>
                                {liveDiff === 0 ? 'Conferma saldo' : 'Salva con rettifica'}
                              </button>
                              <button
                                type="button"
                                className="reconcile-cancel"
                                disabled={busy}
                                onClick={() => {
                                  setReconcilingAccountId(null)
                                  setReconcileError('')
                                }}
                              >
                                Annulla
                              </button>
                            </div>
                          </form>
                          <LiveStatus
                            message={reconcileError}
                            politeness="assertive"
                            className="reconcile-error"
                          />
                        </div>
                      )}
                      {isDeleting && (
                        <div className="danger-box">
                          <p>
                            Questo conto ha {linkedSummaryParts.join(' e ')}. Scegli come procedere:
                          </p>
                          {otherAccounts.length > 0 && a.opening !== 0 && (
                            <p>
                              Spostando, anche il saldo iniziale di {money(a.opening, cur)} passa al
                              conto scelto.
                            </p>
                          )}
                          {otherAccounts.length > 0 && (
                            <div className="danger-row">
                              <label>
                                Sposta su
                                <select
                                  value={reassignTargetId}
                                  onChange={(e) => setReassignTargetId(e.target.value)}
                                >
                                  {otherAccounts.map((other) => (
                                    <option key={other.id} value={other.id}>
                                      {other.name}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <button
                                type="button"
                                className="quiet-button"
                                disabled={busy || !reassignTargetId}
                                onClick={() =>
                                  mutate(
                                    scheduleCount > 0
                                      ? `Conto "${a.name}" eliminato; movimenti e ricorrenze spostati.`
                                      : `Conto "${a.name}" eliminato e movimenti spostati.`,
                                    (current) =>
                                      deleteAccount(current, a.id, {
                                        mode: 'reassign',
                                        targetAccountId: reassignTargetId,
                                      }),
                                    () => setDeletingAccountId(null),
                                  )
                                }
                              >
                                Sposta ed elimina
                              </button>
                            </div>
                          )}
                          <div className="inline-actions">
                            <button
                              type="button"
                              className="quiet-button danger-button"
                              disabled={busy}
                              onClick={() =>
                                mutate(
                                  `Conto "${a.name}" e ${cascadeParts.join(' e ')} eliminati.`,
                                  (current) => deleteAccount(current, a.id, { mode: 'cascade' }),
                                  () => setDeletingAccountId(null),
                                )
                              }
                            >
                              Elimina conto e {cascadeParts.join(' e ')}
                            </button>
                            <button
                              type="button"
                              className="quiet-button"
                              disabled={busy}
                              onClick={() => setDeletingAccountId(null)}
                            >
                              Annulla
                            </button>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </article>
              )
            })}
            {ledger.accounts.length === 0 && (
              <article className="panel investment-panel empty-state-panel">
                <h2>Nessun conto registrato</h2>
                <p>
                  {page === 'Panoramica'
                    ? 'Aggiungi almeno un conto bancario o una carta per monitorare saldi e movimenti nella panoramica.'
                    : 'Compila il modulo qui sotto per aggiungere il tuo primo conto bancario o carta.'}
                </p>
                {page === 'Panoramica' && onNavigate && (
                  <div className="empty-state-actions">
                    <button type="button" className="connect" onClick={() => onNavigate('Conti')}>
                      Aggiungi un conto
                    </button>
                  </div>
                )}
              </article>
            )}
          </div>
        )}

        {page === 'Conti' && foreignCurrencies.length > 0 && (
          <section
            className="panel investment-panel fx-rates-panel"
            aria-label="Tassi di cambio verso EUR"
          >
            <h2>Tassi di cambio verso EUR</h2>
            <form
              className="fx-rates-form"
              noValidate
              onSubmit={(event) => {
                event.preventDefault()
                const nextRates: Record<string, number> = {}
                for (const cur of foreignCurrencies) {
                  const stored = ledger.fxRatesToEur?.[cur]
                  // An untouched field keeps the stored number as it is, without re-reading the text.
                  if (stored && fxRateDrafts[cur] === undefined) {
                    nextRates[cur] = stored.rate
                    continue
                  }
                  const rawVal = fxRateDrafts[cur] ?? ''
                  if (!rawVal.trim()) {
                    setFxRateError(`Inserisci il tasso di cambio verso EUR per ${cur}.`)
                    return
                  }
                  const parsed = parseFxRate(rawVal)
                  if (!Number.isFinite(parsed)) {
                    setFxRateError(
                      `Tasso non valido per ${cur}. Inserisci un numero positivo (es. 0,9200).`,
                    )
                    return
                  }
                  nextRates[cur] = parsed
                }
                setFxRateError('')
                mutate(
                  'Tassi di cambio verso EUR aggiornati.',
                  (current) => setFxRatesToEur(current, nextRates),
                  () => setFxRateDrafts({}),
                )
              }}
            >
              {foreignCurrencies.map((cur) => {
                const stored = ledger.fxRatesToEur?.[cur]
                const value = fxRateDrafts[cur] ?? (stored ? formatFxRate(stored.rate) : '')
                return (
                  <div className="fx-rate-row" key={cur}>
                    <label className="fx-rate-label">
                      <span>1 {cur} =</span>
                      <input
                        className="fx-rate-input"
                        name={`fx-${cur}`}
                        inputMode="decimal"
                        placeholder="0,9200"
                        aria-label={`Tasso di cambio 1 ${cur} in EUR`}
                        value={value}
                        onChange={(e) => {
                          setFxRateError('')
                          setFxRateDrafts((prev) => ({ ...prev, [cur]: e.target.value }))
                        }}
                      />
                      <span>EUR</span>
                    </label>
                    <span className="fx-rate-updated">
                      {formatFxUpdatedLabel(stored?.updatedAt, today)}
                    </span>
                  </div>
                )
              })}
              <button className="connect" disabled={busy}>
                Salva tassi
              </button>
              <LiveStatus message={fxRateError} politeness="assertive" className="fx-rate-error" />
            </form>
          </section>
        )}

        {page === 'Conti' && (
          <article className="panel investment-panel">
            <h2>Aggiungi conto o carta</h2>
            <form
              noValidate
              onSubmit={(event) => {
                event.preventDefault()
                const form = event.currentTarget
                const d = new FormData(form)
                const name = field(d, 'name')
                const currency = field(d, 'currency') || newAccountCurrency
                const parsedOpening = parseCentsField(field(d, 'opening'))
                const nextErrors: FieldErrors = {}
                if (!name) nextErrors.name = 'Inserisci un nome per il conto.'
                if (!parsedOpening.ok) nextErrors.opening = parsedOpening.error
                if (Object.keys(nextErrors).length > 0) {
                  clearError()
                  accountErrors.setErrors(nextErrors)
                  return
                }
                const opening = parsedOpening.ok ? parsedOpening.value : 0
                const provider = newProvider
                const classification = newClassification
                const subtype = newSubtype
                accountErrors.clearErrors()
                saveLedger(
                  form,
                  'Conto aggiunto.',
                  (current) =>
                    addAccount(current, {
                      name,
                      provider,
                      opening,
                      classification,
                      subtype,
                      currency,
                    }),
                  () => {
                    accountErrors.clearErrors()
                    setNewProvider('ING')
                    setNewClassification('asset')
                    setNewSubtype('checking')
                    setNewAccountCurrency(DEFAULT_CURRENCY)
                  },
                )
              }}
            >
              <FormErrorSummary
                errors={accountErrors.errors}
                fieldLabels={dynamicAccountFieldLabels}
                fieldId={accountErrors.fieldId}
                submitCount={accountErrors.submitCount}
              />
              <FormField label="Istituto" id={accountErrors.fieldId('provider')}>
                {(props) => (
                  <select
                    {...props}
                    name="provider"
                    value={newProvider}
                    onChange={(e) => handleProviderChange(e.target.value)}
                  >
                    {PROVIDERS.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                )}
              </FormField>
              <FormField label="Classificazione" id={accountErrors.fieldId('classification')}>
                {(props) => (
                  <select
                    {...props}
                    name="classification"
                    value={newClassification}
                    onChange={(e) =>
                      handleNewClassificationChange(e.target.value as AccountClassification)
                    }
                  >
                    <option value="asset">Attività</option>
                    <option value="liability">Passività</option>
                  </select>
                )}
              </FormField>
              <FormField label="Tipo" id={accountErrors.fieldId('subtype')}>
                {(props) => (
                  <select
                    {...props}
                    name="subtype"
                    value={newSubtype}
                    onChange={(e) => setNewSubtype(e.target.value as AccountSubtype)}
                  >
                    <option value="checking">Conto corrente</option>
                    <option value="savings">Conto deposito</option>
                    <option value="credit_card">Carta di credito</option>
                    <option value="loan">Prestito / Mutuo</option>
                    <option value="other">Altro</option>
                  </select>
                )}
              </FormField>
              <FormField label="Valuta" id={accountErrors.fieldId('currency')}>
                {(props) => (
                  <select
                    {...props}
                    name="currency"
                    value={newAccountCurrency}
                    onChange={(e) => setNewAccountCurrency(e.target.value)}
                  >
                    {SUPPORTED_CURRENCIES.map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                )}
              </FormField>
              <FormField
                label="Nome"
                id={accountErrors.fieldId('name')}
                error={accountErrors.errors.name}
              >
                {(props) => (
                  <input
                    {...props}
                    name="name"
                    required
                    maxLength={80}
                    onChange={() => accountErrors.clearField('name')}
                  />
                )}
              </FormField>
              <FormField
                label={`Saldo iniziale in ${newAccountCurrency}`}
                id={accountErrors.fieldId('opening')}
                error={accountErrors.errors.opening}
              >
                {(props) => (
                  <>
                    <input
                      {...props}
                      name="opening"
                      defaultValue="0"
                      required
                      inputMode="decimal"
                      onChange={() => accountErrors.clearField('opening')}
                    />
                    {newClassification === 'liability' && (
                      <p className="account-opening-hint">
                        Per un debito esistente inserisci un valore negativo (es. -1920).
                      </p>
                    )}
                  </>
                )}
              </FormField>
              <div className="form-submit-slot">
                <button className="connect" disabled={busy}>
                  Salva conto
                </button>
              </div>
            </form>
            <p>
              Registrazione manuale. Il collegamento agli istituti richiede un provider Open Banking
              configurato.
            </p>
          </article>
        )}
        {page === 'Conti' && ledger.accounts.length > 0 && (
          <CsvImportWizard
            accounts={ledger.accounts}
            existingMovements={ledger.movements}
            savedMappings={ledger.importMappings}
            categories={categories}
            payeeRules={ledger.payeeRules}
            busy={busy}
            onFileChange={() => setPendingRollback(null)}
            onConfirmImport={(params) =>
              run(async () => {
                setPendingRollback(null)
                const next = applyImportBatch(vault.ledger, params)
                await onCommit(
                  next,
                  `Importati ${params.movements.length} movimenti da ${params.fileName}.`,
                )
                setCommitSeq((seq) => seq + 1)
              })
            }
          />
        )}

        {page === 'Conti' && (ledger.importBatches?.length ?? 0) > 0 && (
          <article className="panel investment-panel">
            <h2 ref={batchesHeadingRef} tabIndex={-1}>
              Importazioni recenti
            </h2>
            <p>
              Ogni importazione CSV è tracciata come batch cifrato. Prima di annullare un batch puoi
              verificare i movimenti e la variazione di saldo che verranno rimossi.
            </p>
            <ul className="batch-list">
              {(ledger.importBatches ?? []).map((batch) => {
                const preview = rollbackPreviews.get(batch.id)
                if (!preview) return null
                const confirming =
                  pendingRollback?.batchId === batch.id && pendingRollback.key === preview.key
                const movementLabel = preview.count === 1 ? 'movimento' : 'movimenti'
                const accountChanges = [...preview.centsByAccount]
                  .map(
                    ([account, cents]) =>
                      `${accountName(account)}: ${signedMoney(cents, accountCurrencyById(account))}`,
                  )
                  .join(' · ')
                return (
                  <li
                    key={batch.id}
                    className={confirming ? 'batch-item batch-item-confirming' : 'batch-item'}
                  >
                    <div className="batch-meta">
                      <strong>{batch.fileName}</strong>
                      <span>
                        {accountName(batch.account)} · {formatItalianDateTime(batch.importedAt)} ·{' '}
                        {preview.count} {movementLabel}
                        {accountChanges && ` · variazione all’annullamento ${accountChanges}`}
                      </span>
                    </div>
                    {!confirming && (
                      <button
                        ref={(node) => {
                          if (node) rollbackButtonRefs.current.set(batch.id, node)
                          else rollbackButtonRefs.current.delete(batch.id)
                        }}
                        type="button"
                        className="rollback-button"
                        aria-label={`Annulla importazione ${batch.fileName}`}
                        disabled={busy}
                        onClick={() => {
                          clearError()
                          onDismissStatus()
                          setPendingRollback({ batchId: batch.id, key: preview.key })
                        }}
                      >
                        Annulla importazione
                      </button>
                    )}
                    {confirming && (
                      <DestructiveConfirm
                        focusKey={batch.id}
                        title={`Confermare l’annullamento di ${batch.fileName}?`}
                        description={
                          <p>
                            {preview.count === 0
                              ? 'Non restano movimenti da rimuovere. Verrà rimossa solo la voce di importazione.'
                              : `${preview.count === 1 ? 'Verrà rimosso 1 movimento' : `Verranno rimossi ${preview.count} movimenti`}. ${accountChanges}`}
                          </p>
                        }
                        confirmLabel="Conferma annullamento"
                        cancelLabel="Mantieni importazione"
                        busy={busy}
                        onCancel={() => {
                          restoreRollbackFocusIdRef.current = batch.id
                          setPendingRollback(null)
                        }}
                        onConfirm={() =>
                          mutate(
                            `Importazione "${batch.fileName}" annullata (${preview.count} ${preview.count === 1 ? 'movimento rimosso' : 'movimenti rimossi'}).`,
                            (current) => confirmImportRollback(current, batch.id, preview.key),
                            () => {
                              focusAfterRollbackRef.current = true
                              setPendingRollback(null)
                            },
                          )
                        }
                      />
                    )}
                  </li>
                )
              })}
            </ul>
          </article>
        )}
        {page === 'Spese' && (
          <UpcomingSchedulesPanel
            dueItems={dueSchedules}
            allSchedules={allSchedules}
            windowDays={windowDays}
            onWindowDaysChange={setWindowDays}
            today={today}
            accountName={accountName}
            accounts={ledger.accounts}
            categories={categories}
            categoryMap={categoryMap}
            spaceById={spaceById}
            money={money}
            signedMoney={signedMoney}
            busy={busy}
            onPost={handlePostSchedule}
            onSkip={handleSkipSchedule}
            onTogglePause={handleTogglePauseSchedule}
            onDelete={handleDeleteSchedule}
            onUpdate={handleUpdateSchedule}
          />
        )}
        {(page === 'Spese' || page === 'Panoramica') && monthlyBreakdown && (
          <MonthlyBudgetPanel
            breakdown={monthlyBreakdown}
            selectedMonth={activeBudgetMonth}
            onChangeMonth={setSelectedBudgetMonth}
            onNavigateToSpese={
              page === 'Panoramica' && onNavigate ? () => onNavigate('Spese') : undefined
            }
          />
        )}
        {page === 'Spese' && (
          <CategoryManagementPanel
            ledger={ledger}
            activeMonth={activeBudgetMonth}
            busy={busy}
            onUpdateLedger={updateLedgerDirect}
          />
        )}
        {(page === 'Spese' || page === 'Panoramica') && (
          <article className="panel investment-panel">
            <h2>Movimenti personali</h2>
            <div
              className="period-summary"
              role="group"
              aria-label="Riepilogo del periodo filtrato"
            >
              <div className="period-stat">
                <span>Entrate</span>
                <strong className={periodIncome > 0 ? 'positive' : undefined}>
                  {money(periodIncome, periodExpensesCurrency)}
                </strong>
              </div>
              <div className="period-stat">
                <span>Uscite</span>
                <strong className={periodExpenses > 0 ? 'negative' : undefined}>
                  {money(periodExpenses, periodExpensesCurrency)}
                </strong>
              </div>
              <div className="period-stat">
                <span>Flusso netto</span>
                <strong
                  className={periodNet > 0 ? 'positive' : periodNet < 0 ? 'negative' : undefined}
                >
                  {signedMoney(periodNet, periodExpensesCurrency)}
                </strong>
              </div>
              <div className="period-stat">
                <span>Movimenti</span>
                <strong>{`${period.length} ${period.length === 1 ? 'movimento' : 'movimenti'}`}</strong>
                {movementsPage.hasMore && (
                  <small>{`Mostrati ${movementsPage.shown} di ${movementsPage.total} movimenti`}</small>
                )}
              </div>
            </div>
            {unpricedCurrencies.length > 0 && (
              <p className="account-fx-missing">
                Totali senza i movimenti in {unpricedCurrencies.join(', ')}: manca il tasso di
                cambio verso EUR.
              </p>
            )}
            <LiveStatus
              politeness="polite"
              visuallyHidden
              message={filterAnnouncement.text}
              announcementKey={filterAnnouncement.seq}
            />
            <div className="history-filters" role="search" aria-label="Filtra movimenti personali">
              <label className="filter-search">
                Cerca
                <input
                  type="search"
                  placeholder="Descrizione o note…"
                  value={filters.query}
                  onChange={(e) => updateFilter('query', e.target.value)}
                />
              </label>
              <label>
                Conto
                <select
                  value={filters.account}
                  onChange={(e) => updateFilter('account', e.target.value)}
                >
                  <option value="">Tutti i conti</option>
                  {ledger.accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Tipo
                <select
                  value={filters.kind}
                  onChange={(e) => updateFilter('kind', e.target.value as MovementKindFilter)}
                >
                  <option value="">Tutti i tipi</option>
                  <option value="expense">Spesa</option>
                  <option value="income">Entrata</option>
                  <option value="transfer">Trasferimento</option>
                  <option value="adjustment">Rettifica</option>
                </select>
              </label>
              {page === 'Spese' && categories.length > 0 && (
                <label>
                  Categoria
                  <select
                    aria-label="Filtra movimenti per categoria"
                    value={effectiveCategoryFilter}
                    onChange={(e) => updateFilter('categoryId', e.target.value)}
                  >
                    <option value="">Tutte le categorie</option>
                    <option value={UNCATEGORIZED_FILTER}>Senza categoria</option>
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Dal
                <input
                  type="date"
                  value={filters.from}
                  onChange={(e) => {
                    updateFilter('from', e.target.value)
                    setFilterChangeCount((c) => c + 1)
                  }}
                />
              </label>
              <label>
                Al
                <input
                  type="date"
                  value={filters.through}
                  onChange={(e) => {
                    updateFilter('through', e.target.value)
                    setFilterChangeCount((c) => c + 1)
                  }}
                />
              </label>
              <button
                type="button"
                className="quiet-button filter-reset"
                disabled={!filtersActive}
                onClick={() => {
                  if (filters.from || filters.through) setFilterChangeCount((c) => c + 1)
                  resetFilters()
                }}
              >
                Azzera filtri
              </button>
            </div>
            {allTags.length > 0 && (
              <div className="tag-filter-bar" role="group" aria-label="Filtra movimenti per tag">
                <span className="tag-filter-label">Tag:</span>
                <button
                  type="button"
                  className={
                    effectiveSelectedTags.length === 0
                      ? 'tag-filter-chip tag-filter-chip-active'
                      : 'tag-filter-chip'
                  }
                  aria-pressed={effectiveSelectedTags.length === 0}
                  onClick={() => setSelectedTags([])}
                >
                  Tutti i tag
                </button>
                {allTags.map((tag) => {
                  const active = effectiveSelectedTags.includes(tag)
                  return (
                    <button
                      key={tag}
                      type="button"
                      className={
                        active ? 'tag-filter-chip tag-filter-chip-active' : 'tag-filter-chip'
                      }
                      aria-pressed={active}
                      onClick={() => toggleTagFilter(tag)}
                    >
                      {tag}
                    </button>
                  )
                })}
              </div>
            )}
            {page === 'Spese' && ledger.accounts.length > 0 && (
              <form
                noValidate
                onSubmit={(event) => {
                  event.preventDefault()
                  const form = event.currentTarget
                  const d = new FormData(form)
                  const parsedAmount = parseCentsField(field(d, 'amount'))
                  const label = field(d, 'label')
                  const kind = field(d, 'kind') as 'income' | 'expense' | 'transfer'
                  const account = field(d, 'account')
                  const date = field(d, 'date')
                  const target = field(d, 'target')
                  const rawCategoryId = field(d, 'categoryId')
                  const notes = field(d, 'notes')
                  const categoryId =
                    kind !== 'transfer' && rawCategoryId && validCategoryIds.has(rawCategoryId)
                      ? rawCategoryId
                      : undefined
                  const nextErrors: FieldErrors = {}
                  if (kind === 'transfer' && (!target || target === account)) {
                    nextErrors.target = 'Scegli un conto di destinazione diverso.'
                  } else if (
                    kind === 'transfer' &&
                    accountCurrencyById(account) !== accountCurrencyById(target)
                  ) {
                    nextErrors.target = CROSS_CURRENCY_TRANSFER_ERROR
                  }
                  if (!date) nextErrors.date = 'Seleziona una data.'
                  if (!label) nextErrors.label = 'Inserisci una descrizione per il movimento.'
                  if (!parsedAmount.ok) nextErrors.amount = parsedAmount.error
                  else if (parsedAmount.value <= 0)
                    nextErrors.amount = 'Inserisci un importo maggiore di zero.'
                  if (notes.length > MAX_MOVEMENT_NOTES_LENGTH) {
                    nextErrors.notes = `Le note possono contenere al massimo ${MAX_MOVEMENT_NOTES_LENGTH} caratteri.`
                  }
                  if (Object.keys(nextErrors).length > 0) {
                    clearError()
                    movementErrors.setErrors(nextErrors)
                    return
                  }
                  const amount = parsedAmount.ok ? parsedAmount.value : 0
                  movementErrors.clearErrors()
                  if (movementRecurring) {
                    const schedule = createPersonalSchedule({
                      label,
                      cents: amount,
                      kind,
                      account,
                      targetAccount: kind === 'transfer' ? target : undefined,
                      categoryId: kind !== 'transfer' ? categoryId : undefined,
                      startDate: date,
                      frequency: recFrequency,
                      dayOfMonth: recDayOfMonth,
                      weekendShift: recWeekendShift,
                    })
                    saveLedger(
                      form,
                      `Ricorrenza «${label}» salvata (prossima scadenza: ${formatIsoDateIt(schedule.nextDueDate)}).`,
                      (current) => addRecurringSchedule(current, schedule),
                      () => {
                        movementErrors.clearErrors()
                        setCreateNotes('')
                        setMovementKind('expense')
                        setMovementRecurring(false)
                      },
                    )
                    return
                  }
                  saveLedger(
                    form,
                    'Movimento registrato.',
                    (current) =>
                      addMovement(current, {
                        account,
                        date,
                        label,
                        amount,
                        kind,
                        targetAccount: target || undefined,
                        categoryId: categoryId || undefined,
                        notes: notes || undefined,
                      }),
                    () => {
                      movementErrors.clearErrors()
                      setCreateNotes('')
                      setMovementKind('expense')
                    },
                  )
                }}
              >
                <FormErrorSummary
                  errors={movementErrors.errors}
                  fieldLabels={dynamicMovementFieldLabels}
                  fieldId={movementErrors.fieldId}
                  submitCount={movementErrors.submitCount}
                />
                <FormField label="Conto" id={movementErrors.fieldId('account')}>
                  {(props) => (
                    <select
                      {...props}
                      name="account"
                      value={activeNewMovementAccountId}
                      onChange={(e) => {
                        setNewMovementAccountId(e.target.value)
                        movementErrors.clearField('target')
                      }}
                    >
                      {ledger.accounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {accountOptionLabel(a)}
                        </option>
                      ))}
                    </select>
                  )}
                </FormField>
                <FormField label="Tipo" id={movementErrors.fieldId('kind')}>
                  {(props) => (
                    <select
                      {...props}
                      name="kind"
                      value={movementKind}
                      onChange={(e) => {
                        setMovementKind(e.target.value as NewMovementKind)
                        movementErrors.clearField('target')
                      }}
                    >
                      <option value="expense">Spesa</option>
                      <option value="income">Entrata</option>
                      <option value="transfer">Trasferimento</option>
                    </select>
                  )}
                </FormField>
                {movementKind === 'transfer' && (
                  <FormField
                    label="Destinazione per trasferimenti"
                    id={movementErrors.fieldId('target')}
                    error={movementErrors.errors.target}
                  >
                    {(props) => (
                      <select
                        {...props}
                        name="target"
                        onChange={() => movementErrors.clearField('target')}
                      >
                        <option value="">Scegli conto</option>
                        {ledger.accounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {accountOptionLabel(a)}
                          </option>
                        ))}
                      </select>
                    )}
                  </FormField>
                )}
                <FormField
                  label="Categoria (facoltativa)"
                  id={movementErrors.fieldId('categoryId')}
                >
                  {(props) => (
                    <select {...props} name="categoryId" defaultValue="">
                      <option value="">Senza categoria</option>
                      {categories.map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.name}
                        </option>
                      ))}
                    </select>
                  )}
                </FormField>
                <FormField
                  label="Data"
                  id={movementErrors.fieldId('date')}
                  error={movementErrors.errors.date}
                >
                  {(props) => (
                    <input
                      {...props}
                      name="date"
                      type="date"
                      defaultValue={today}
                      required
                      onChange={(e) => {
                        movementErrors.clearField('date')
                        if (isValidIsoDate(e.target.value)) {
                          setRecDayOfMonth(Number(e.target.value.slice(8, 10)) || 1)
                        }
                      }}
                    />
                  )}
                </FormField>
                <FormField
                  label="Descrizione"
                  id={movementErrors.fieldId('label')}
                  error={movementErrors.errors.label}
                >
                  {(props) => (
                    <input
                      {...props}
                      name="label"
                      required
                      maxLength={120}
                      onChange={() => movementErrors.clearField('label')}
                    />
                  )}
                </FormField>
                <FormField
                  label={`Importo in ${activeNewMovementCurrency}`}
                  id={movementErrors.fieldId('amount')}
                  error={movementErrors.errors.amount}
                >
                  {(props) => (
                    <input
                      {...props}
                      name="amount"
                      required
                      inputMode="decimal"
                      onChange={() => movementErrors.clearField('amount')}
                    />
                  )}
                </FormField>
                <FormField
                  label="Note (facoltative)"
                  id={movementErrors.fieldId('notes')}
                  error={movementErrors.errors.notes}
                  className="movement-notes-field"
                >
                  {(props) => (
                    <>
                      <input
                        {...props}
                        name="notes"
                        value={createNotes}
                        maxLength={MAX_MOVEMENT_NOTES_LENGTH}
                        placeholder="Es. Prenotazione hotel #viaggio-roma #rimborso"
                        list={
                          createNoteSuggestions.length > 0
                            ? 'create-movement-tag-suggestions'
                            : undefined
                        }
                        onChange={(e) => {
                          setCreateNotes(e.target.value)
                          movementErrors.clearField('notes')
                        }}
                      />
                      {createNoteSuggestions.length > 0 && (
                        <datalist id="create-movement-tag-suggestions">
                          {createNoteSuggestions.map((suggestion) => (
                            <option key={suggestion} value={suggestion} />
                          ))}
                        </datalist>
                      )}
                    </>
                  )}
                </FormField>
                <div className="form-submit-slot">
                  <button className="connect" disabled={busy}>
                    {movementRecurring ? 'Salva ricorrenza' : 'Registra movimento'}
                  </button>
                </div>
                <RecurringFields
                  enabled={movementRecurring}
                  onToggle={setMovementRecurring}
                  frequency={recFrequency}
                  onFrequencyChange={setRecFrequency}
                  dayOfMonth={recDayOfMonth}
                  onDayOfMonthChange={setRecDayOfMonth}
                  weekendShift={recWeekendShift}
                  onWeekendShiftChange={setRecWeekendShift}
                  idPrefix="movement"
                />
              </form>
            )}
            {page === 'Spese' && ledger.accounts.length === 0 && (
              <div className="guided-empty-state">
                <p>
                  Per registrare spese, entrate o trasferimenti aggiungi prima almeno un conto
                  {onNavigate ? '.' : ' nella sezione Conti.'}
                </p>
                {onNavigate && (
                  <button type="button" className="connect" onClick={() => onNavigate('Conti')}>
                    Aggiungi un conto
                  </button>
                )}
              </div>
            )}
            <LiveStatus
              visuallyHidden
              politeness="assertive"
              message={
                confirmingBulkDelete && selectedCount > 0
                  ? `Eliminare definitivamente ${selectedCount} ${selectedCount === 1 ? 'movimento' : 'movimenti'}?`
                  : ''
              }
            />
            {selectedCount > 0 && (
              <div
                className="bulk-action-bar"
                role="region"
                aria-label="Azioni di gruppo sui movimenti selezionati"
              >
                <strong className="bulk-count">
                  {selectedCount}{' '}
                  {selectedCount === 1 ? 'movimento selezionato' : 'movimenti selezionati'}
                </strong>
                {!confirmingBulkDelete ? (
                  <div className="bulk-controls">
                    <div className="bulk-control-group">
                      {ledger.accounts.length > 0 && (
                        <select
                          aria-label="Sposta nel conto"
                          value={bulkAccount}
                          disabled={busy}
                          onChange={(e) => setBulkAccount(e.target.value)}
                        >
                          <option value="">Sposta nel conto…</option>
                          {ledger.accounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                        </select>
                      )}
                      <input
                        aria-label="Aggiorna data selezionati"
                        type="date"
                        value={bulkDate}
                        disabled={busy}
                        onChange={(e) => setBulkDate(e.target.value)}
                      />
                      <button
                        type="button"
                        className="quiet-button"
                        disabled={busy || (!bulkAccount && !bulkDate)}
                        onClick={() => {
                          const targetAccount = bulkAccount || undefined
                          const targetDate = bulkDate || undefined
                          const count = selectedCount
                          mutate(
                            targetAccount && !targetDate
                              ? `Conto aggiornato per ${count} ${count === 1 ? 'movimento' : 'movimenti'}.`
                              : `Aggiornati ${count} ${count === 1 ? 'movimento' : 'movimenti'}.`,
                            (current) =>
                              bulkUpdateMovements(current, visibleSelectedIds, {
                                account: targetAccount,
                                date: targetDate,
                              }),
                            clearBulkSelection,
                          )
                        }}
                      >
                        Applica modifiche
                      </button>
                    </div>
                    <div className="bulk-control-group">
                      <select
                        aria-label="Cambia tipo"
                        value={bulkKind}
                        disabled={busy}
                        onChange={(e) => setBulkKind(e.target.value as '' | 'expense' | 'income')}
                      >
                        <option value="">Cambia tipo…</option>
                        <option value="expense">Spesa</option>
                        <option value="income">Entrata</option>
                      </select>
                      <button
                        type="button"
                        className="quiet-button"
                        disabled={busy || !bulkKind}
                        onClick={() => {
                          if (!bulkKind) return
                          const targetKind = bulkKind
                          const count = selectedCount
                          mutate(
                            `Tipo aggiornato a ${targetKind === 'income' ? 'Entrata' : 'Spesa'} per ${count} ${count === 1 ? 'movimento' : 'movimenti'}.`,
                            (current) =>
                              applyBulkKindChange(current, effectiveSelectedIds, targetKind),
                            clearBulkSelection,
                          )
                        }}
                      >
                        Applica tipo
                      </button>
                    </div>
                    {canLinkSelected && (
                      <button
                        type="button"
                        className="quiet-button"
                        disabled={busy}
                        onClick={() =>
                          mutate(
                            'Movimenti collegati come trasferimento.',
                            (current) =>
                              linkMovementsAsTransfer(
                                current,
                                visibleSelectedIds[0],
                                visibleSelectedIds[1],
                              ),
                            clearBulkSelection,
                          )
                        }
                      >
                        Collega come trasferimento
                      </button>
                    )}
                    <button
                      type="button"
                      className="rollback-button"
                      disabled={busy}
                      onClick={() => setConfirmingBulkDelete(true)}
                    >
                      Elimina selezionati
                    </button>
                    <button
                      type="button"
                      className="quiet-button"
                      disabled={busy}
                      onClick={clearBulkSelection}
                    >
                      Deseleziona
                    </button>
                  </div>
                ) : (
                  <div className="bulk-confirm-row">
                    <span>
                      Eliminare definitivamente {selectedCount}{' '}
                      {selectedCount === 1 ? 'movimento' : 'movimenti'}?
                    </span>
                    <button
                      type="button"
                      className="rollback-button"
                      disabled={busy}
                      onClick={() => {
                        const count = selectedCount
                        mutate(
                          count === 1
                            ? 'Eliminato 1 movimento dall’archivio privato.'
                            : `Eliminati ${count} movimenti dall’archivio privato.`,
                          (current) => bulkDeleteMovements(current, visibleSelectedIds),
                          clearBulkSelection,
                        )
                      }}
                    >
                      Conferma eliminazione
                    </button>
                    <button
                      type="button"
                      className="quiet-button"
                      disabled={busy}
                      onClick={() => setConfirmingBulkDelete(false)}
                    >
                      Annulla
                    </button>
                  </div>
                )}
              </div>
            )}

            <LiveStatus
              visuallyHidden
              message={
                ledger.movements.length > 0 && movementsPage.total === 0
                  ? 'Nessun movimento corrisponde ai filtri attivi.'
                  : ''
              }
            />
            {ledger.movements.length === 0 ? (
              page === 'Panoramica' && ledger.accounts.length > 0 ? (
                <div className="empty-state-block">
                  <p>Nessun movimento registrato per i tuoi conti.</p>
                  {onNavigate && (
                    <div className="empty-state-actions">
                      <button
                        type="button"
                        className="quiet-button"
                        onClick={() => onNavigate('Spese')}
                      >
                        Vai a Spese
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                !(page === 'Spese' && ledger.accounts.length === 0) && (
                  <p className="empty-state-muted">
                    {page === 'Spese'
                      ? 'Nessun movimento registrato. Usa il modulo qui sopra per registrare il primo movimento.'
                      : 'Nessun movimento registrato. Aggiungi prima un conto per iniziare a tracciare le spese.'}
                  </p>
                )
              )
            ) : movementsPage.total === 0 ? (
              <div className="movements-empty">
                <p>Nessun movimento corrisponde ai filtri attivi.</p>
                <button type="button" className="quiet-button" onClick={resetFilters}>
                  Azzera filtri
                </button>
              </div>
            ) : (
              <>
                <div className="movement-list-header">
                  <label className="movement-select-all">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      ref={(el) => {
                        if (el) el.indeterminate = someVisibleSelected
                      }}
                      onChange={toggleSelectAll}
                    />
                    <span>Seleziona tutti i visibili ({movementsPage.items.length})</span>
                  </label>
                </div>
                <div className="csv-table-scroll movements-table-scroll">
                  <table className="csv-table movements-table">
                    <thead>
                      <tr>
                        <th scope="col" className="movement-select-col" aria-label="Selezione" />
                        <th scope="col">Data</th>
                        <th scope="col">Descrizione</th>
                        <th scope="col">Conto</th>
                        <th scope="col">Tipo</th>
                        <th scope="col" className="num">
                          Importo
                        </th>
                        <th scope="col">Azioni</th>
                      </tr>
                    </thead>
                    <tbody>
                      {movementsPage.items.map((m) => {
                        const pair = transferPairs.get(m.id)
                        const category = m.categoryId ? categoryMap.get(m.categoryId) : undefined
                        const isEditing = editingMovementId === m.id
                        const isSelected = effectiveSelectedIds.has(m.id)
                        const link =
                          movementLinks.get(m.id) ?? (pair ? movementLinks.get(pair.id) : undefined)
                        const sourceAccount = pair
                          ? m.cents < 0
                            ? m.account
                            : pair.account
                          : m.account
                        const noteDisplay = splitNotesAndTags(m.notes)
                        if (isEditing) {
                          return (
                            <tr key={m.id} className="movement-row-editing">
                              <td colSpan={7}>
                                <form
                                  noValidate
                                  className="inline-edit-form"
                                  onSubmit={(event) => {
                                    event.preventDefault()
                                    const d = new FormData(event.currentTarget)
                                    const date = field(d, 'date')
                                    const label = field(d, 'label')
                                    // A linked movement has no inputs for these: they keep their current values.
                                    const account = link ? sourceAccount : field(d, 'account')
                                    const kind = link
                                      ? m.kind
                                      : (field(d, 'kind') as Movement['kind'])
                                    const target =
                                      !link && kind === 'transfer' ? field(d, 'target') : ''
                                    const rawCategoryId = field(d, 'categoryId')
                                    const categoryId =
                                      kind !== 'transfer' &&
                                      rawCategoryId &&
                                      validCategoryIds.has(rawCategoryId)
                                        ? rawCategoryId
                                        : undefined
                                    const parsedAmount = link
                                      ? { ok: true as const, value: Math.abs(m.cents) }
                                      : parseCentsField(field(d, 'amount'))
                                    const nextErrors: FieldErrors = {}
                                    if (!date || !isValidIsoDate(date))
                                      nextErrors.date = 'Inserisci una data valida.'
                                    if (!label)
                                      nextErrors.label =
                                        'Inserisci una descrizione per il movimento.'
                                    const isUnlinkedTransfer = !pair && m.kind === 'transfer'
                                    if (
                                      !link &&
                                      kind === 'transfer' &&
                                      (target === account || (!target && !isUnlinkedTransfer))
                                    ) {
                                      nextErrors.target = pair
                                        ? 'Scegli due conti diversi per il trasferimento.'
                                        : 'Scegli un conto di destinazione diverso.'
                                    } else if (
                                      target &&
                                      accountCurrencyById(account) !== accountCurrencyById(target)
                                    ) {
                                      nextErrors.target = CROSS_CURRENCY_TRANSFER_ERROR
                                    }
                                    if (!parsedAmount.ok) nextErrors.amount = parsedAmount.error
                                    else if (parsedAmount.value <= 0 && m.cents !== 0)
                                      nextErrors.amount = 'Inserisci un importo maggiore di zero.'
                                    if (Object.keys(nextErrors).length > 0) {
                                      clearError()
                                      editMovementErrors.setErrors(nextErrors)
                                      queueMicrotask(() =>
                                        editMovementErrors.focusFirstInvalid(nextErrors),
                                      )
                                      return
                                    }
                                    const amount = parsedAmount.ok ? parsedAmount.value : 0
                                    editMovementErrors.clearAll()
                                    commitInline(
                                      pair && kind !== 'transfer'
                                        ? 'Trasferimento scollegato e movimento aggiornato.'
                                        : target
                                          ? 'Trasferimento collegato aggiornato.'
                                          : 'Movimento aggiornato.',
                                      (current) =>
                                        updateMovement(current, m.id, {
                                          account,
                                          date,
                                          label,
                                          amount,
                                          kind,
                                          targetAccount: target || undefined,
                                          categoryId,
                                          otherLeg: field(d, 'otherLeg') || undefined,
                                          notes: field(d, 'notes'),
                                        }),
                                      () => {
                                        editMovementErrors.clearAll()
                                        setEditingMovementId(null)
                                        setEditNotes('')
                                      },
                                      editMovementErrors.setOperationalError,
                                    )
                                  }}
                                >
                                  <LiveStatus
                                    message={editMovementErrors.operationalError}
                                    politeness="assertive"
                                    className="operational-alert"
                                  />
                                  <FormField
                                    compact
                                    label="Data"
                                    id={editMovementErrors.fieldId('date')}
                                    error={editMovementErrors.errors.date}
                                  >
                                    {(props) => (
                                      <input
                                        {...props}
                                        name="date"
                                        type="date"
                                        defaultValue={m.date}
                                        required
                                        onChange={() => editMovementErrors.clearField('date')}
                                      />
                                    )}
                                  </FormField>
                                  <FormField
                                    compact
                                    label="Descrizione"
                                    id={editMovementErrors.fieldId('label')}
                                    error={editMovementErrors.errors.label}
                                  >
                                    {(props) => (
                                      <input
                                        {...props}
                                        name="label"
                                        defaultValue={m.label}
                                        required
                                        maxLength={120}
                                        onChange={() => editMovementErrors.clearField('label')}
                                      />
                                    )}
                                  </FormField>
                                  {link && (
                                    <p className="inline-edit-note">
                                      Importo (
                                      {money(Math.abs(m.cents), accountCurrencyById(sourceAccount))}
                                      ), conto ({accountName(sourceAccount)}).{' '}
                                      {linkedMovementMessage(link)}
                                    </p>
                                  )}
                                  {!link && (
                                    <>
                                      <FormField
                                        compact
                                        label={
                                          pair && editMovementKind === 'transfer'
                                            ? 'Conto origine'
                                            : 'Conto'
                                        }
                                        id={editMovementErrors.fieldId('account')}
                                      >
                                        {(props) => (
                                          <select
                                            {...props}
                                            name="account"
                                            value={editMovementAccountId}
                                            onChange={(e) => {
                                              setEditMovementAccountId(e.target.value)
                                              editMovementErrors.clearField('target')
                                            }}
                                          >
                                            {ledger.accounts.map((a) => (
                                              <option key={a.id} value={a.id}>
                                                {accountOptionLabel(a)}
                                              </option>
                                            ))}
                                          </select>
                                        )}
                                      </FormField>
                                      <FormField
                                        compact
                                        label="Tipo"
                                        id={editMovementErrors.fieldId('kind')}
                                      >
                                        {(props) => (
                                          <select
                                            {...props}
                                            name="kind"
                                            value={editMovementKind}
                                            onChange={(e) => {
                                              const kind = e.target.value as Movement['kind']
                                              setEditMovementKind(kind)
                                              setEditMovementAccountId(
                                                kind === 'transfer' ? sourceAccount : m.account,
                                              )
                                              editMovementErrors.clearField('target')
                                            }}
                                          >
                                            <option value="expense">Spesa</option>
                                            <option value="income">Entrata</option>
                                            <option value="transfer">Trasferimento</option>
                                            {m.kind === 'adjustment' && (
                                              <option value="adjustment">Rettifica</option>
                                            )}
                                          </select>
                                        )}
                                      </FormField>
                                      {editMovementKind === 'transfer' && (
                                        <FormField
                                          compact
                                          label={
                                            pair
                                              ? 'Conto destinazione'
                                              : m.cents > 0
                                                ? 'Conto di provenienza'
                                                : 'Destinazione'
                                          }
                                          id={editMovementErrors.fieldId('target')}
                                          error={editMovementErrors.errors.target}
                                        >
                                          {(props) => (
                                            <select
                                              {...props}
                                              name="target"
                                              value={editMovementTarget}
                                              onChange={(e) => {
                                                setEditMovementTarget(e.target.value)
                                                editMovementErrors.clearField('target')
                                              }}
                                            >
                                              <option value="">Scegli conto</option>
                                              {ledger.accounts.map((a) => (
                                                <option key={a.id} value={a.id}>
                                                  {accountOptionLabel(a)}
                                                </option>
                                              ))}
                                            </select>
                                          )}
                                        </FormField>
                                      )}
                                      {!pair && editMovementKind === 'transfer' && (
                                        <FormField
                                          compact
                                          label="Riga sull’altro conto"
                                          id={editMovementErrors.fieldId('otherLeg')}
                                        >
                                          {(props) => (
                                            <select
                                              {...props}
                                              key={editMovementTarget}
                                              name="otherLeg"
                                              defaultValue=""
                                            >
                                              <option value="">
                                                Collega se già segnata come trasferimento
                                              </option>
                                              <option value={NEW_TRANSFER_LEG}>
                                                Creane una nuova
                                              </option>
                                              {(editMovementTarget
                                                ? oppositeLegs(
                                                    ledger.movements,
                                                    m,
                                                    editMovementTarget,
                                                  )
                                                : []
                                              ).map((leg) => (
                                                <option key={leg.id} value={leg.id}>
                                                  Collega: {leg.date} · {leg.label} ·{' '}
                                                  {accountName(leg.account)} ·{' '}
                                                  {money(
                                                    leg.cents,
                                                    accountCurrencyById(leg.account),
                                                  )}
                                                </option>
                                              ))}
                                            </select>
                                          )}
                                        </FormField>
                                      )}
                                    </>
                                  )}
                                  {editMovementKind !== 'transfer' && categories.length > 0 && (
                                    <FormField
                                      compact
                                      label="Categoria"
                                      id={editMovementErrors.fieldId('categoryId')}
                                    >
                                      {(props) => (
                                        <select
                                          {...props}
                                          name="categoryId"
                                          defaultValue={category ? category.id : ''}
                                        >
                                          <option value="">Senza categoria</option>
                                          {categories.map((option) => (
                                            <option key={option.id} value={option.id}>
                                              {option.name}
                                            </option>
                                          ))}
                                        </select>
                                      )}
                                    </FormField>
                                  )}
                                  {!link && (
                                    <FormField
                                      compact
                                      label={`Importo in ${activeEditMovementCurrency}`}
                                      id={editMovementErrors.fieldId('amount')}
                                      error={editMovementErrors.errors.amount}
                                    >
                                      {(props) => (
                                        <input
                                          {...props}
                                          name="amount"
                                          defaultValue={formatCentsInput(Math.abs(m.cents))}
                                          required
                                          inputMode="decimal"
                                          onChange={() => editMovementErrors.clearField('amount')}
                                        />
                                      )}
                                    </FormField>
                                  )}
                                  <FormField
                                    compact
                                    label="Note (facoltative)"
                                    id={editMovementErrors.fieldId('notes')}
                                    className="inline-notes-field"
                                  >
                                    {(props) => (
                                      <>
                                        <input
                                          {...props}
                                          name="notes"
                                          value={editNotes}
                                          maxLength={MAX_MOVEMENT_NOTES_LENGTH}
                                          placeholder="Es. Prenotazione hotel #viaggio-roma #rimborso"
                                          list={
                                            editNoteSuggestions.length > 0
                                              ? 'edit-movement-tag-suggestions'
                                              : undefined
                                          }
                                          onChange={(e) => setEditNotes(e.target.value)}
                                        />
                                        {editNoteSuggestions.length > 0 && (
                                          <datalist id="edit-movement-tag-suggestions">
                                            {editNoteSuggestions.map((suggestion) => (
                                              <option key={suggestion} value={suggestion} />
                                            ))}
                                          </datalist>
                                        )}
                                      </>
                                    )}
                                  </FormField>
                                  <div className="inline-actions">
                                    <button className="connect" disabled={busy}>
                                      Salva
                                    </button>
                                    <button
                                      type="button"
                                      className="quiet-button"
                                      disabled={busy}
                                      onClick={() => {
                                        editMovementErrors.clearAll()
                                        setEditingMovementId(null)
                                        setEditNotes('')
                                      }}
                                    >
                                      Annulla
                                    </button>
                                  </div>
                                  {pair && editMovementKind !== 'transfer' && (
                                    <p className="inline-edit-note">
                                      Cambiando tipo da Trasferimento, il movimento collegato su{' '}
                                      {accountName(pair.account)} verrà scollegato al salvataggio.
                                    </p>
                                  )}
                                </form>
                              </td>
                            </tr>
                          )
                        }
                        const showCategoryControl =
                          m.kind !== 'transfer' &&
                          ((page === 'Spese' && categories.length > 0) || Boolean(category))
                        return (
                          <tr
                            key={m.id}
                            className={isSelected ? 'movement-row-selected' : undefined}
                          >
                            <td className="movement-select-col">
                              <input
                                type="checkbox"
                                aria-label={`Seleziona ${m.label} del ${m.date}`}
                                checked={isSelected}
                                onChange={() => toggleMovementSelection(m.id)}
                              />
                            </td>
                            <td className="movement-date">{formatItalianDate(m.date)}</td>
                            <td className="movement-label">
                              <span>{m.label}</span>
                              {m.personalExpenseCents !== undefined &&
                                m.personalExpenseCents > 0 &&
                                m.personalExpenseCents !== -m.cents && (
                                  <span className="movement-personal-share">
                                    {' '}
                                    · Quota personale {money(m.personalExpenseCents)}
                                  </span>
                                )}
                              {(pair || m.importBatchId || showCategoryControl) && (
                                <span className="movement-meta-badges">
                                  {pair && (
                                    <span className="ledger-badge">
                                      Trasferimento ↔ {accountName(pair.account)}
                                    </span>
                                  )}
                                  {m.importBatchId && (
                                    <span className="ledger-badge ledger-badge-muted">CSV</span>
                                  )}
                                  {m.kind !== 'transfer' &&
                                    (page === 'Spese' && categories.length > 0 ? (
                                      <select
                                        className="movement-category-select"
                                        aria-label={`Categoria per ${m.label} del ${m.date}`}
                                        disabled={busy}
                                        value={category ? category.id : ''}
                                        onChange={(e) => {
                                          const nextCategoryId = e.target.value || undefined
                                          void updateLedgerDirect(
                                            (current) =>
                                              assignMovementCategory(current, m.id, nextCategoryId),
                                            'Categoria del movimento aggiornata.',
                                          )
                                        }}
                                      >
                                        <option value="">Senza categoria</option>
                                        {categories.map((option) => (
                                          <option key={option.id} value={option.id}>
                                            {option.name}
                                          </option>
                                        ))}
                                      </select>
                                    ) : category ? (
                                      <CategoryBadge category={category} />
                                    ) : null)}
                                </span>
                              )}
                              {(noteDisplay.text || noteDisplay.tags.length > 0) && (
                                <div className="ledger-row-notes">
                                  {noteDisplay.text && (
                                    <span className="ledger-note-text">{noteDisplay.text}</span>
                                  )}
                                  {noteDisplay.tags.map((tag) => {
                                    const active = effectiveSelectedTags.includes(tag)
                                    return (
                                      <button
                                        key={tag}
                                        type="button"
                                        className={`ledger-tag-chip ledger-tag-chip-${getTagColorVariant(tag)}${active ? ' ledger-tag-chip-active' : ''}`}
                                        aria-pressed={active}
                                        onClick={() => toggleTagFilter(tag)}
                                      >
                                        {tag}
                                      </button>
                                    )
                                  })}
                                </div>
                              )}
                            </td>
                            <td className="movement-account">{accountName(m.account)}</td>
                            <td>
                              <span className={`movement-badge movement-badge-${m.kind}`}>
                                {movementKindLabels[m.kind]}
                              </span>
                            </td>
                            <td
                              className={`num movement-amount${m.kind === 'expense' || (m.kind === 'adjustment' && m.cents < 0) ? ' negative' : m.kind === 'income' || m.kind === 'adjustment' ? ' positive' : ''}`}
                            >
                              {signedMoney(m.cents, accountCurrencyById(m.account))}
                            </td>
                            <td className="movement-actions">
                              <div className="inline-actions">
                                <button
                                  type="button"
                                  className="quiet-button"
                                  disabled={busy}
                                  onClick={() => {
                                    editMovementErrors.clearAll()
                                    setEditingMovementId(m.id)
                                    setEditMovementKind(m.kind)
                                    setEditMovementAccountId(
                                      m.kind === 'transfer' ? sourceAccount : m.account,
                                    )
                                    setEditNotes(m.notes ?? '')
                                    setEditMovementTarget(
                                      pair ? (m.cents < 0 ? pair.account : m.account) : '',
                                    )
                                  }}
                                >
                                  Modifica
                                </button>
                                {pair && m.transferGroup && (
                                  <button
                                    type="button"
                                    className="quiet-button"
                                    disabled={busy}
                                    onClick={() =>
                                      mutate('Trasferimento scollegato.', (current) =>
                                        unlinkTransfer(current, m.transferGroup!),
                                      )
                                    }
                                  >
                                    Scollega
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="quiet-button danger-button"
                                  disabled={busy}
                                  onClick={() =>
                                    mutate(
                                      pair
                                        ? 'Trasferimento collegato eliminato.'
                                        : 'Movimento eliminato.',
                                      (current) => deleteMovement(current, m.id),
                                      () =>
                                        setSelectedIds((prev) => {
                                          const next = new Set(prev)
                                          next.delete(m.id)
                                          if (pair) next.delete(pair.id)
                                          return next
                                        }),
                                    )
                                  }
                                >
                                  Elimina
                                </button>
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                {movementsPage.hasMore && (
                  <div className="movements-pagination-actions">
                    <button
                      type="button"
                      className="quiet-button"
                      onClick={() => showMoreMovements(movementsPage.total)}
                    >
                      Mostra altri
                    </button>
                  </div>
                )}
              </>
            )}
          </article>
        )}
        {page === 'Condivisi' && (
          <SharedSpacesSection
            ledger={ledger}
            busy={busy}
            onSaveLedger={saveLedgerState}
            onNotice={setLocalNotice}
            renderSpaceSchedules={renderSpaceSchedules}
          />
        )}
        {showCopilot && copilotOpen && (
          <LocalCopilotDrawer
            key={page}
            onClose={handleCloseCopilot}
            scopeLabel={formatLedgerCopilotScope({
              page,
              totalMovements: sortedPeriod.length,
              accountCount: ledger.accounts.length,
              spaceCount: ledger.spaces.length,
            })}
            context={() =>
              buildPrivateLedgerCopilotContext({
                page,
                ledger,
                from: filters.from,
                through: filters.through,
                filters: { ...filters, tags: effectiveSelectedTags },
                periodCount: period.length,
                periodIncome,
                periodExpenses,
                periodNet,
                periodExpensesCurrency,
                unpricedCurrencies,
                sortedPeriod,
                accountName,
                balance,
                money,
                netWorth,
                budgetMonth: activeBudgetMonth,
                dueSchedules: page === 'Condivisi' ? sharedDueSchedules : dueSchedules,
              })
            }
          />
        )}
        {page === 'Profilo' && (
          <div className="vault-stack">
            <article className="panel investment-panel">
              <h2>Backup ed esportazione</h2>
              {isDemo ? (
                <p>
                  Modalità esempio attiva: i dati sintetici restano solo in memoria e non vengono
                  cifrati né salvati sul dispositivo. Crea il tuo archivio per esportare copie
                  cifrate.
                </p>
              ) : (
                <>
                  <p>
                    Archivio locale sbloccato. Accesso Google, Drive e inviti remoti sono in
                    preparazione.
                  </p>
                  <p>Per ripristinare la copia cifrata servono il file e la stessa passphrase.</p>
                </>
              )}
              <div className="vault-actions">
                <button
                  type="button"
                  className="connect"
                  disabled={busy || isDemo}
                  onClick={() => {
                    if (isDemo || import.meta.env.MODE === 'demo') return
                    const backup = encryptedBackup()
                    if (!backup) return
                    downloadFile('finance-tracker-cifrato.json', backup, 'application/json')
                    notifyLocal('Copia cifrata esportata (finance-tracker-cifrato.json).')
                  }}
                >
                  Esporta copia cifrata
                </button>
              </div>
              <div className="vault-export-plain">
                <h3>Esportazione leggibile (non cifrata)</h3>
                <p className="vault-warning">
                  Attenzione: i file CSV e JSON leggibili non sono cifrati. Chiunque abbia accesso
                  al file potrà leggere conti, saldi e movimenti in chiaro.
                </p>
                <div className="vault-actions">
                  <button
                    type="button"
                    className="quiet-button"
                    disabled={busy}
                    onClick={() => setPendingPlainExport('movements-csv')}
                  >
                    Esporta CSV movimenti
                  </button>
                  <button
                    type="button"
                    className="quiet-button"
                    disabled={busy}
                    onClick={() => setPendingPlainExport('accounts-csv')}
                  >
                    Esporta CSV conti
                  </button>
                  <button
                    type="button"
                    className="quiet-button"
                    disabled={busy}
                    onClick={() => setPendingPlainExport('json')}
                  >
                    Esporta JSON
                  </button>
                </div>
                {pendingPlainExport && (
                  <div className="vault-confirm-box">
                    <p>
                      <strong>Conferma esportazione in chiaro:</strong> stai per scaricare un file{' '}
                      <strong>non cifrato</strong> ({plainExportLabels[pendingPlainExport]}) sul tuo
                      dispositivo.
                    </p>
                    <div className="vault-actions">
                      <button
                        type="button"
                        className="danger-button"
                        disabled={busy}
                        onClick={() => executePlainExport(pendingPlainExport)}
                      >
                        Conferma download non cifrato
                      </button>
                      <button
                        type="button"
                        className="quiet-button"
                        disabled={busy}
                        onClick={() => setPendingPlainExport(undefined)}
                      >
                        Annulla
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </article>
            {!isDemo && (
              <article className="panel investment-panel">
                <h2>Cambia passphrase</h2>
                <p className="vault-tip">
                  Consiglio: esporta prima una copia cifrata di sicurezza qui sopra nel caso tu
                  voglia tornare alla versione precedente.
                </p>
                <form
                  onSubmit={(event) => {
                    event.preventDefault()
                    const form = event.currentTarget
                    const data = new FormData(form)
                    const currentPassword = String(data.get('currentPassword') ?? '')
                    const nextPassword = String(data.get('nextPassword') ?? '')
                    const confirmNextPassword = String(data.get('confirmNextPassword') ?? '')
                    void run(async () => {
                      await vault.changePassphrase(
                        currentPassword,
                        nextPassword,
                        confirmNextPassword,
                      )
                      form.reset()
                      notifyLocal(
                        'Passphrase aggiornata e archivio ricifrato. Usa la nuova passphrase al prossimo accesso.',
                      )
                    })
                  }}
                >
                  <label>
                    Passphrase attuale
                    <input
                      type="password"
                      name="currentPassword"
                      required
                      autoComplete="current-password"
                    />
                  </label>
                  <label>
                    Nuova passphrase
                    <input
                      type="password"
                      name="nextPassword"
                      minLength={MIN_PASSPHRASE_LENGTH}
                      required
                      autoComplete="new-password"
                    />
                  </label>
                  <label>
                    Conferma nuova passphrase
                    <input
                      type="password"
                      name="confirmNextPassword"
                      minLength={MIN_PASSPHRASE_LENGTH}
                      required
                      autoComplete="new-password"
                    />
                  </label>
                  <button className="connect" disabled={busy}>
                    Aggiorna passphrase
                  </button>
                </form>
              </article>
            )}
          </div>
        )}
      </>
    </div>
  )
}
