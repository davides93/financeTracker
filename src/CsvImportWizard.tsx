import { useMemo, useRef, useState } from 'react'
import { formatItalianDate } from './formatDate'
import { accountCurrency, formatCents } from './formatters'
import { useFocusHandoff } from './useFocusHandoff'
import { LiveStatus } from './LiveStatus'
import {
  detectDelimiter,
  detectHeaderRow,
  indicesToColumnMapping,
  parseCsvRows,
  prepareHistoryWithOptions,
  previewKindOptions,
} from './historyImport'
import type { CsvColumnIndices, CsvImportResult, CsvRowError, RawCsvRow } from './historyImport'
import {
  createEmptyManualOverrides,
  hasManualOverrides,
  resolveRowSettings,
} from './csvWizardState'
import type { ManualOverrides } from './csvWizardState'
import type {
  Account,
  Category,
  CsvDateFormat,
  CsvDelimiter,
  CsvNumberFormat,
  Movement,
  PayeeRule,
  SavedImportProfile,
} from './ledgerVault'
import { DEFAULT_PAGE_SIZE, paginateItems, useIncrementalPagination } from './pagination'
import { ScrollableTableRegion } from './ScrollableTableRegion'

const MAX_CSV_BYTES = 5_000_000
const PAGE_SIZE = 20

const PREVIEW_KIND_LABELS: Record<Movement['kind'], string> = {
  transfer: 'Trasferimento',
  expense: 'Spesa',
  income: 'Entrata',
  adjustment: 'Rettifica',
}

const DELIMITER_LABELS: Record<CsvDelimiter, string> = {
  ',': 'Virgola (,)',
  ';': 'Punto e virgola (;)',
  '\t': 'Tabulazione (Tab)',
}

const KIND_SEARCH_LABELS: Record<Movement['kind'], string> = {
  transfer: 'trasferimento',
  expense: 'spesa',
  income: 'entrata',
  adjustment: 'rettifica',
}

const EMPTY_INDICES: CsvColumnIndices = {
  date: -1,
  label: -1,
  amount: -1,
  debit: -1,
  credit: -1,
  currency: -1,
  fee: -1,
  state: -1,
  type: -1,
  externalId: -1,
  notes: -1,
}

type Props = {
  accounts: Account[]
  existingMovements: Movement[]
  savedMappings?: Record<string, SavedImportProfile>
  categories?: Category[]
  payeeRules?: PayeeRule[]
  busy: boolean
  onFileChange?: () => void
  onConfirmImport: (params: {
    account: string
    fileName: string
    movements: Movement[]
    profile: SavedImportProfile
    newCategories?: Category[]
    saveMapping?: boolean
  }) => Promise<boolean>
}

export function CsvDiagnostics({
  errors,
  resetKey,
  open,
  onToggle,
  expectedCurrency = 'EUR',
}: {
  errors: readonly CsvRowError[]
  resetKey: unknown
  open: boolean
  onToggle: (open: boolean) => void
  expectedCurrency?: string
}) {
  const { visibleCount, showMore } = useIncrementalPagination(resetKey, DEFAULT_PAGE_SIZE)
  const page = open ? paginateItems(errors, visibleCount) : null

  return (
    <details
      className="csv-diagnostics"
      open={open}
      onToggle={(e) => onToggle(e.currentTarget.open)}
    >
      <summary>Mostra diagnostica righe saltate ({errors.length})</summary>
      {open && page && (
        <div className="csv-preview-list">
          <p className="csv-helper">
            Mostrate {page.shown} di {page.total} righe con errori
          </p>
          <ScrollableTableRegion aria-label="Tabella diagnostica righe saltate">
            <table className="csv-table">
              <thead>
                <tr>
                  <th scope="col">Riga</th>
                  <th scope="col">Colonna</th>
                  <th scope="col">Tipo</th>
                  <th scope="col">Valore</th>
                  <th scope="col">Motivo</th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((err, i) => (
                  <tr key={`${err.rowNumber}-${err.column}-${i}`}>
                    <td>Riga {err.rowNumber}</td>
                    <td>
                      <strong>{err.column}</strong>
                    </td>
                    <td>
                      <span className={err.kind === 'non_eur' ? 'csv-badge-warn' : 'csv-badge-err'}>
                        {err.kind === 'non_eur'
                          ? expectedCurrency === 'EUR'
                            ? 'Non EUR'
                            : `Non ${expectedCurrency}`
                          : 'Non valida'}
                      </span>
                    </td>
                    <td>
                      <code>{err.rawValue || '—'}</code>
                    </td>
                    <td>{err.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableTableRegion>
          {page.hasMore && (
            <div className="csv-pagination">
              <button type="button" className="quiet-button" onClick={() => showMore(page.total)}>
                Mostra altri
              </button>
            </div>
          )}
        </div>
      )}
    </details>
  )
}

export function CsvImportWizard({
  accounts,
  existingMovements,
  savedMappings,
  categories = [],
  payeeRules = [],
  busy,
  onFileChange,
  onConfirmImport,
}: Props) {
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [account, setAccount] = useState<string>(accounts[0]?.id ?? '')
  const [expenseTracker, setExpenseTracker] = useState(false)
  const [fileName, setFileName] = useState('')
  const [rawText, setRawText] = useState('')
  const [delimiter, setDelimiter] = useState<CsvDelimiter>(',')
  const [detectedDelimiter, setDetectedDelimiter] = useState<CsvDelimiter>(',')
  const [rawRows, setRawRows] = useState<RawCsvRow[]>([])
  const [headerRow, setHeaderRow] = useState(0)
  const [columns, setColumns] = useState<CsvColumnIndices>(EMPTY_INDICES)
  const [dateFormat, setDateFormat] = useState<CsvDateFormat>('YYYY-MM-DD')
  const [numberFormat, setNumberFormat] = useState<CsvNumberFormat>('1.234,56')
  const [defaultCurrency, setDefaultCurrency] = useState<string>(() => accountCurrency(accounts[0]))
  const [skipInvalidRows, setSkipInvalidRows] = useState(true)
  const [appliedSavedProfile, setAppliedSavedProfile] = useState(false)
  const [manualOverrides, setManualOverrides] = useState<ManualOverrides>(
    createEmptyManualOverrides,
  )
  const [wizardError, setWizardError] = useState({ text: '', seq: 0 })
  const [previewStatus, setPreviewStatus] = useState({ text: '', seq: 0 })
  const [analyzing, setAnalyzing] = useState(false)
  const [preview, setPreview] = useState<CsvImportResult>()
  const [kindOverrides, setKindOverrides] = useState<Record<string, Movement['kind']>>({})
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)
  const [categoryOverrides, setCategoryOverrides] = useState<Record<string, string>>({})
  const [searchQuery, setSearchQuery] = useState('')
  const [page, setPage] = useState(1)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const generatePreviewButtonRef = useRef<HTMLButtonElement>(null)

  const resetFocusHandoff = useFocusHandoff({
    targetRef: fileInputRef,
    fallbackRef: headingRef,
    ready: step === 1 && !preview && !busy,
  })
  const mappingFocusHandoff = useFocusHandoff({
    targetRef: generatePreviewButtonRef,
    fallbackRef: headingRef,
    ready: step === 2 && !busy,
  })
  const showWizardError = (text: string) =>
    setWizardError((prev) => ({ text, seq: text ? prev.seq + 1 : prev.seq }))
  const showPreviewStatus = (text: string) =>
    setPreviewStatus((prev) => ({ text, seq: text ? prev.seq + 1 : prev.seq }))

  const selectedAccountId = accounts.some((a) => a.id === account)
    ? account
    : (accounts[0]?.id ?? '')
  const selectedAccount = accounts.find((a) => a.id === selectedAccountId)
  const selectedAccountName = selectedAccount?.name ?? 'Conto'
  const savedProfileForAccount = savedMappings?.[selectedAccountId]
  const manualEditsActive = hasManualOverrides(manualOverrides)
  const targetCurrency = accountCurrency(selectedAccount)
  const headers = rawRows[headerRow]?.cells ?? []

  function initializeFromRows(
    rows: RawCsvRow[],
    chosenHeaderRow: number,
    options?: {
      saved?: SavedImportProfile
      preserveOverrides?: boolean
    },
    currencyOverride?: string,
  ) {
    const resolved = resolveRowSettings({
      rows,
      chosenHeaderRow,
      saved: options?.saved,
      current: options?.preserveOverrides
        ? { columns, dateFormat, numberFormat, defaultCurrency, skipInvalidRows }
        : undefined,
      overrides: options?.preserveOverrides ? manualOverrides : undefined,
      expectedCurrency: currencyOverride ?? targetCurrency,
    })
    setHeaderRow(resolved.headerRow)
    setColumns(resolved.columns)
    setDateFormat(resolved.dateFormat)
    setNumberFormat(resolved.numberFormat)
    setDefaultCurrency(resolved.defaultCurrency)
    setSkipInvalidRows(resolved.skipInvalidRows)
    setAppliedSavedProfile(resolved.appliedSavedProfile)
  }

  async function handleFileChange(file: File | undefined) {
    onFileChange?.()
    showWizardError('')
    showPreviewStatus('')
    setPreview(undefined)
    setKindOverrides({})
    setDiagnosticsOpen(false)
    if (!file) return
    if (!file.size || file.size > MAX_CSV_BYTES) {
      showWizardError('Seleziona un file CSV non vuoto fino a 5 MB.')
      return
    }
    try {
      const text = await file.text()
      const detected = detectDelimiter(text)
      const isExpenseFile =
        text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ===
        'Date,Description,Category,Amount,Currency'
      setExpenseTracker(isExpenseFile && file.name.toLowerCase() === 'expenses.csv')
      const saved = isExpenseFile ? undefined : savedMappings?.[selectedAccountId]
      const activeDelimiter = saved?.delimiter ?? detected
      const rows = parseCsvRows(text, activeDelimiter)
      if (rows.length < 2) {
        showWizardError('Il file CSV contiene troppo poche righe per essere importato.')
        return
      }
      const chosenHeader =
        saved && saved.headerRow >= 0 && saved.headerRow < rows.length - 1
          ? saved.headerRow
          : detectHeaderRow(rows)

      setFileName(file.name)
      setRawText(text)
      setDetectedDelimiter(detected)
      setDelimiter(activeDelimiter)
      setRawRows(rows)
      setManualOverrides(createEmptyManualOverrides())
      initializeFromRows(rows, chosenHeader, { saved })
      setStep(1)
    } catch (err) {
      showWizardError(err instanceof Error ? err.message : 'Impossibile leggere il file CSV.')
    }
  }

  function handleAccountChange(nextAccountId: string) {
    setAccount(nextAccountId)
    setPreview(undefined)
    setKindOverrides({})
    setDiagnosticsOpen(false)
    showWizardError('')
    showPreviewStatus('')
    const nextCurrency = accountCurrency(accounts.find((a) => a.id === nextAccountId))
    if (!rawText) {
      setDefaultCurrency(nextCurrency)
      return
    }
    try {
      const saved = savedMappings?.[nextAccountId]
      const activeDelimiter = saved?.delimiter ?? detectedDelimiter
      const rows =
        activeDelimiter === delimiter && rawRows.length > 0
          ? rawRows
          : parseCsvRows(rawText, activeDelimiter)
      const chosenHeader =
        saved && saved.headerRow >= 0 && saved.headerRow < rows.length - 1
          ? saved.headerRow
          : detectHeaderRow(rows)
      if (rows !== rawRows) {
        setDelimiter(activeDelimiter)
        setRawRows(rows)
      }
      setManualOverrides(createEmptyManualOverrides())
      initializeFromRows(rows, chosenHeader, { saved }, nextCurrency)
    } catch (err) {
      showWizardError(err instanceof Error ? err.message : 'Errore nella rilettura del CSV.')
    }
  }

  function handleDelimiterChange(nextDelimiter: CsvDelimiter) {
    setDelimiter(nextDelimiter)
    showWizardError('')
    showPreviewStatus('')
    setPreview(undefined)
    setKindOverrides({})
    setDiagnosticsOpen(false)
    if (!rawText) return
    try {
      const rows = parseCsvRows(rawText, nextDelimiter)
      setRawRows(rows)
      const detectedHeader = detectHeaderRow(rows)
      initializeFromRows(rows, detectedHeader, {
        saved: manualEditsActive ? undefined : savedProfileForAccount,
        preserveOverrides: true,
      })
    } catch (err) {
      showWizardError(
        err instanceof Error ? err.message : 'Errore nel parsing con il delimitatore scelto.',
      )
    }
  }

  function handleHeaderRowChange(nextHeaderRow: number) {
    showWizardError('')
    showPreviewStatus('')
    setPreview(undefined)
    setKindOverrides({})
    setDiagnosticsOpen(false)
    initializeFromRows(rawRows, nextHeaderRow, {
      saved: manualEditsActive ? undefined : savedProfileForAccount,
      preserveOverrides: true,
    })
  }

  function handleReapplySavedProfile() {
    const saved = savedMappings?.[selectedAccountId]
    if (!saved || !rawText) return
    showWizardError('')
    showPreviewStatus('')
    setPreview(undefined)
    setDiagnosticsOpen(false)
    try {
      const rows =
        saved.delimiter === delimiter && rawRows.length > 0
          ? rawRows
          : parseCsvRows(rawText, saved.delimiter)
      const chosenHeader =
        saved.headerRow >= 0 && saved.headerRow < rows.length - 1
          ? saved.headerRow
          : detectHeaderRow(rows)
      if (rows !== rawRows) {
        setDelimiter(saved.delimiter)
        setRawRows(rows)
      }
      setManualOverrides(createEmptyManualOverrides())
      initializeFromRows(rows, chosenHeader, { saved })
    } catch (err) {
      showWizardError(
        err instanceof Error ? err.message : 'Errore nell’applicazione del profilo salvato.',
      )
    }
  }

  const mappingValidationError = useMemo(() => {
    if (columns.date < 0) return 'Seleziona la colonna Data per continuare.'
    if (columns.label < 0) return 'Seleziona la colonna Descrizione per continuare.'
    if (columns.amount < 0 && columns.debit < 0 && columns.credit < 0) {
      return 'Seleziona la colonna Importo oppure almeno una tra Addebito e Accredito.'
    }
    if (columns.currency < 0 && defaultCurrency !== targetCurrency) {
      return `Mappa la colonna Valuta oppure attiva ${targetCurrency} come valuta predefinita.`
    }
    return ''
  }, [columns, defaultCurrency, targetCurrency])

  async function runPreview() {
    showWizardError('')
    if (mappingValidationError) {
      showWizardError(mappingValidationError)
      return
    }
    setAnalyzing(true)
    showPreviewStatus('Analisi del file CSV in corso…')
    try {
      const result = await prepareHistoryWithOptions(
        rawText,
        selectedAccountId,
        existingMovements,
        {
          delimiter,
          headerRow,
          dateFormat,
          numberFormat,
          expenseTracker,
          expectedCurrency: targetCurrency,
          defaultCurrency,
          columns,
          rawRows,
          payeeRules,
          categories,
        },
      )
      setPreview(result)
      setKindOverrides({})
      setDiagnosticsOpen(false)
      setCategoryOverrides({})
      setSearchQuery('')
      setPage(1)
      setStep(3)
      showPreviewStatus(
        `Anteprima CSV pronta: ${result.movements.length} nuovi movimenti, ${result.duplicates} già presenti, ${result.errors.length} righe con errori, variazione netta ${formatCents(result.netCents)}.`,
      )
    } catch (err) {
      showPreviewStatus('')
      showWizardError(err instanceof Error ? err.message : 'Errore durante l’analisi del CSV.')
    } finally {
      setAnalyzing(false)
    }
  }

  function resetWizard() {
    resetFocusHandoff.arm()
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
    setStep(1)
    setFileName('')
    setRawText('')
    setRawRows([])
    setHeaderRow(0)
    setColumns(EMPTY_INDICES)
    setPreview(undefined)
    setKindOverrides({})
    setDiagnosticsOpen(false)
    setCategoryOverrides({})
    showWizardError('')
    showPreviewStatus('')
    setAppliedSavedProfile(false)
    setManualOverrides(createEmptyManualOverrides())
    setSearchQuery('')
    setPage(1)
  }

  const previewCategories = useMemo(
    () => [...categories, ...(preview?.newCategories ?? [])],
    [categories, preview],
  )

  const resolvedPreviewMovements = useMemo(() => {
    if (!preview) return []
    const validIds = new Set(previewCategories.map((c) => c.id))
    return preview.movements.map((m) => {
      const nextKind = kindOverrides[m.id] ?? m.kind
      if (Object.prototype.hasOwnProperty.call(categoryOverrides, m.id)) {
        const chosen = categoryOverrides[m.id]
        if (chosen && validIds.has(chosen)) return { ...m, kind: nextKind, categoryId: chosen }
        const copy: Movement = { ...m, kind: nextKind }
        delete copy.categoryId
        return copy
      }
      if (m.categoryId && !validIds.has(m.categoryId)) {
        const copy: Movement = { ...m, kind: nextKind }
        delete copy.categoryId
        return copy
      }
      return nextKind !== m.kind ? { ...m, kind: nextKind } : m
    })
  }, [preview, kindOverrides, categoryOverrides, previewCategories])

  const transferCount = useMemo(
    () => resolvedPreviewMovements.reduce((count, m) => count + (m.kind === 'transfer' ? 1 : 0), 0),
    [resolvedPreviewMovements],
  )

  const autoMatchedCount = useMemo(
    () => (preview ? preview.movements.filter((m) => Boolean(m.categoryId)).length : 0),
    [preview],
  )

  const categorizedCount = useMemo(
    () => resolvedPreviewMovements.filter((m) => Boolean(m.categoryId)).length,
    [resolvedPreviewMovements],
  )

  const filteredMovements = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return resolvedPreviewMovements
    return resolvedPreviewMovements.filter(
      (m) =>
        m.label.toLowerCase().includes(q) ||
        m.date.includes(q) ||
        formatItalianDate(m.date).includes(q) ||
        KIND_SEARCH_LABELS[m.kind].includes(q) ||
        (m.notes?.toLowerCase().includes(q) ?? false),
    )
  }, [resolvedPreviewMovements, searchQuery])

  const totalPages = Math.max(1, Math.ceil(filteredMovements.length / PAGE_SIZE))
  const safePage = Math.min(page, totalPages)
  const paginatedMovements = filteredMovements.slice(
    (safePage - 1) * PAGE_SIZE,
    safePage * PAGE_SIZE,
  )

  const canConfirm =
    Boolean(preview) &&
    (preview?.movements.length ?? 0) > 0 &&
    ((preview?.errors.length ?? 0) === 0 || skipInvalidRows) &&
    !busy

  async function handleConfirm() {
    if (!preview || !canConfirm) return
    const profile: SavedImportProfile = {
      delimiter,
      headerRow,
      dateFormat,
      numberFormat,
      defaultCurrency,
      skipInvalidRows,
      columns: indicesToColumnMapping(headers, columns),
    }
    const saved = await onConfirmImport({
      account: selectedAccountId,
      fileName: fileName || 'estratto.csv',
      movements: resolvedPreviewMovements,
      newCategories: preview.newCategories,
      saveMapping: !expenseTracker,
      profile,
    })
    if (saved) {
      resetWizard()
    }
  }

  const columnSelect = (label: string, fieldKey: keyof CsvColumnIndices, required = false) => (
    <label key={fieldKey}>
      <span>
        {label}
        {required ? ' *' : ''}
      </span>
      <select
        name={`col-${fieldKey}`}
        value={columns[fieldKey]}
        onChange={(e) => {
          const nextValue = Number(e.target.value)
          setColumns((prev) => ({ ...prev, [fieldKey]: nextValue }))
          setManualOverrides((prev) => ({
            ...prev,
            columns: { ...prev.columns, [fieldKey]: true },
          }))
          setAppliedSavedProfile(false)
        }}
      >
        <option value={-1}>{required ? '— Seleziona colonna —' : '— Non mappata —'}</option>
        {headers.map((h, i) => (
          <option key={i} value={i}>
            {h || `Colonna ${i + 1}`} (col. {i + 1})
          </option>
        ))}
      </select>
    </label>
  )

  return (
    <article className="panel investment-panel csv-wizard">
      <div className="csv-wizard-header">
        <div>
          <h2 ref={headingRef} tabIndex={-1}>
            Importa storico movimenti (CSV)
          </h2>
          <p>
            Importazione guidata in 3 passaggi: rileva delimitatore e intestazioni, mappa le colonne
            bancarie e verifica ogni movimento prima di salvare.
          </p>
        </div>
        {rawRows.length > 0 && (
          <button type="button" className="quiet-button" disabled={busy} onClick={resetWizard}>
            Ricomincia
          </button>
        )}
      </div>

      <ol className="csv-steps" aria-label="Passaggi importazione CSV">
        <li className={step === 1 ? 'active' : step > 1 ? 'done' : ''}>
          <button
            type="button"
            disabled={busy}
            aria-current={step === 1 ? 'step' : undefined}
            onClick={() => setStep(1)}
          >
            <span>1</span> Impostazione file
          </button>
        </li>
        <li className={step === 2 ? 'active' : step > 2 ? 'done' : ''}>
          <button
            type="button"
            disabled={busy || rawRows.length < 2}
            aria-current={step === 2 ? 'step' : undefined}
            onClick={() => setStep(2)}
          >
            <span>2</span> Mappatura colonne
          </button>
        </li>
        <li className={step === 3 ? 'active' : ''}>
          <button
            type="button"
            disabled={busy || !preview}
            aria-current={step === 3 ? 'step' : undefined}
            onClick={() => preview && setStep(3)}
          >
            <span>3</span> Anteprima e conferma
          </button>
        </li>
      </ol>

      <LiveStatus
        politeness="assertive"
        message={wizardError.text}
        announcementKey={wizardError.seq}
        className="csv-alert"
      />
      <LiveStatus
        politeness="polite"
        visuallyHidden
        message={previewStatus.text}
        announcementKey={previewStatus.seq}
      />

      {step === 1 && (
        <div className="csv-step-body">
          <div className="csv-controls-grid">
            <div className="csv-account-field">
              <label>
                <span>Conto di importazione</span>
                <select
                  name="account"
                  value={selectedAccountId}
                  onChange={(e) => handleAccountChange(e.target.value)}
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({accountCurrency(a)})
                    </option>
                  ))}
                </select>
              </label>
              <p className="csv-helper">
                Valuta attesa del conto: {targetCurrency}. Le righe in {targetCurrency} verranno
                importate senza errori.
              </p>
            </div>
            <label>
              <span>Estratto CSV (max 5 MB)</span>
              <input
                ref={fileInputRef}
                type="file"
                name="history"
                accept=".csv,text/csv,.txt"
                onChange={(e) => void handleFileChange(e.target.files?.[0])}
              />
            </label>
          </div>

          {rawRows.length > 0 && (
            <>
              {(appliedSavedProfile || savedProfileForAccount) && (
                <div className="csv-info-banner csv-banner-row">
                  <p>
                    {appliedSavedProfile ? (
                      <>
                        Profilo salvato per <strong>{selectedAccountName}</strong> applicato
                        automaticamente. Puoi modificare qualsiasi impostazione prima di continuare.
                      </>
                    ) : (
                      <>
                        Modifiche manuali attive per <strong>{selectedAccountName}</strong>. Le
                        colonne e i formati scelti vengono mantenuti se cambi delimitatore o
                        intestazione.
                      </>
                    )}
                  </p>
                  {savedProfileForAccount && (
                    <button
                      type="button"
                      className="quiet-button"
                      disabled={busy}
                      onClick={handleReapplySavedProfile}
                    >
                      Riapplica profilo salvato
                    </button>
                  )}
                </div>
              )}

              <div className="csv-controls-grid">
                <label>
                  <span>Delimitatore (rilevato: {DELIMITER_LABELS[detectedDelimiter]})</span>
                  <select
                    name="delimiter"
                    value={delimiter}
                    onChange={(e) => handleDelimiterChange(e.target.value as CsvDelimiter)}
                  >
                    <option value=",">Virgola (,)</option>
                    <option value=";">Punto e virgola (;)</option>
                    <option value={'\t'}>Tabulazione (Tab)</option>
                  </select>
                </label>
                <label>
                  <span>Riga di intestazione (salta il preambolo bancario)</span>
                  <select
                    name="headerRow"
                    value={headerRow}
                    onChange={(e) => handleHeaderRowChange(Number(e.target.value))}
                  >
                    {rawRows.slice(0, 25).map((r, idx) => (
                      <option key={idx} value={idx}>
                        Riga {r.lineNumber} ({r.cells.length} col.) —{' '}
                        {r.cells.slice(0, 3).join(' | ').slice(0, 60)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="csv-raw-preview">
                <p className="csv-helper">
                  File caricato: <strong>{fileName}</strong> ({rawRows.length} righe non vuote).
                  Seleziona una riga per impostarla come intestazione:
                </p>
                <ScrollableTableRegion aria-label="Tabella anteprima righe CSV">
                  <table className="csv-table">
                    <thead>
                      <tr>
                        <th scope="col">Riga</th>
                        <th scope="col">Stato</th>
                        <th scope="col">Contenuto (prime colonne)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rawRows.slice(0, 15).map((r, idx) => {
                        const isHeader = idx === headerRow
                        const isPreamble = idx < headerRow
                        const statusLabel = isHeader
                          ? 'Intestazione'
                          : isPreamble
                            ? 'Preambolo ignorato'
                            : 'Dati'
                        const rowActionLabel = isHeader
                          ? `${statusLabel} — riga ${r.lineNumber} selezionata come intestazione`
                          : `${statusLabel} — imposta riga ${r.lineNumber} come intestazione`
                        return (
                          <tr
                            key={idx}
                            className={
                              isHeader ? 'csv-row-header' : isPreamble ? 'csv-row-preamble' : ''
                            }
                          >
                            <td>{r.lineNumber}</td>
                            <td>
                              <button
                                type="button"
                                className="csv-row-select"
                                aria-pressed={isHeader}
                                aria-label={rowActionLabel}
                                onClick={() => handleHeaderRowChange(idx)}
                              >
                                {statusLabel}
                              </button>
                            </td>
                            <td>{r.cells.slice(0, 6).join(' · ')}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </ScrollableTableRegion>
              </div>

              <div className="csv-actions">
                <button
                  type="button"
                  className="connect"
                  disabled={busy || rawRows.length < 2}
                  onClick={() => setStep(2)}
                >
                  Continua alla mappatura
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {step === 2 && (
        <div className="csv-step-body">
          {(appliedSavedProfile || savedProfileForAccount) && (
            <div className="csv-info-banner csv-banner-row">
              <p>
                {appliedSavedProfile ? (
                  <>
                    Mappatura e formati precompilati dall’ultima importazione confermata su{' '}
                    <strong>{selectedAccountName}</strong>.
                  </>
                ) : (
                  <>
                    Modifiche manuali attive su <strong>{selectedAccountName}</strong>. Puoi
                    riapplicare in qualsiasi momento il profilo salvato.
                  </>
                )}
              </p>
              {savedProfileForAccount && (
                <button
                  type="button"
                  className="quiet-button"
                  disabled={busy}
                  onClick={handleReapplySavedProfile}
                >
                  Riapplica profilo salvato
                </button>
              )}
            </div>
          )}

          <h3>Campi principali</h3>
          <div className="csv-controls-grid">
            {columnSelect('Data', 'date', true)}
            {columnSelect('Descrizione', 'label', true)}
            {columnSelect('Importo (con segno)', 'amount', false)}
          </div>

          <h3>Campi facoltativi</h3>
          <div className="csv-controls-grid">
            {columnSelect('Addebito (uscite)', 'debit')}
            {columnSelect('Accredito (entrate)', 'credit')}
            {columnSelect('Valuta', 'currency')}
            {columnSelect('Commissione (Fee)', 'fee')}
            {columnSelect('Stato movimento', 'state')}
            {columnSelect('Tipo movimento', 'type')}
            {columnSelect('ID esterno', 'externalId')}
            {columnSelect('Note / Memo', 'notes')}
          </div>

          <h3>Formati e gestione errori</h3>
          <div className="csv-controls-grid">
            <label>
              <span>Formato data</span>
              <select
                name="dateFormat"
                value={dateFormat}
                onChange={(e) => {
                  setDateFormat(e.target.value as CsvDateFormat)
                  setManualOverrides((prev) => ({ ...prev, dateFormat: true }))
                  setAppliedSavedProfile(false)
                }}
              >
                <option value="YYYY-MM-DD">YYYY-MM-DD (es. 2026-01-31)</option>
                <option value="DD/MM/YYYY">DD/MM/YYYY (es. 31/01/2026)</option>
                <option value="MM/DD/YYYY">MM/DD/YYYY (es. 01/31/2026)</option>
              </select>
            </label>
            <label>
              <span>Formato numeri</span>
              <select
                name="numberFormat"
                value={numberFormat}
                onChange={(e) => {
                  setNumberFormat(e.target.value as CsvNumberFormat)
                  setManualOverrides((prev) => ({ ...prev, numberFormat: true }))
                  setAppliedSavedProfile(false)
                }}
              >
                <option value="1.234,56">1.234,56 (europeo)</option>
                <option value="1,234.56">1,234.56 (anglosassone)</option>
              </select>
            </label>
          </div>

          <div className="csv-checkboxes">
            {headers.join(',') === 'Date,Description,Category,Amount,Currency' && (
              <label className="csv-checkbox">
                <input
                  type="checkbox"
                  checked={expenseTracker}
                  onChange={(e) => setExpenseTracker(e.target.checked)}
                />
                <span>
                  Expense Tracker · importa gli importi come uscite e conserva le categorie
                </span>
              </label>
            )}
            <label className="csv-checkbox">
              <input
                type="checkbox"
                checked={defaultCurrency === targetCurrency}
                onChange={(e) => {
                  setDefaultCurrency(e.target.checked ? targetCurrency : '')
                  setManualOverrides((prev) => ({ ...prev, defaultCurrency: true }))
                  setAppliedSavedProfile(false)
                }}
              />
              <span>
                Usa {targetCurrency} come valuta predefinita quando la colonna Valuta non è mappata
              </span>
            </label>
            <label className="csv-checkbox">
              <input
                type="checkbox"
                checked={skipInvalidRows}
                onChange={(e) => {
                  setSkipInvalidRows(e.target.checked)
                  setManualOverrides((prev) => ({ ...prev, skipInvalidRows: true }))
                  setAppliedSavedProfile(false)
                }}
              />
              <span>
                Salta righe con valuta diversa da {targetCurrency} o non valide e importa i
                movimenti {targetCurrency} validi
              </span>
            </label>
          </div>

          {mappingValidationError && <p className="csv-helper-error">{mappingValidationError}</p>}

          <div className="csv-actions">
            <button
              type="button"
              className="quiet-button"
              disabled={busy || analyzing}
              onClick={() => setStep(1)}
            >
              Indietro
            </button>
            <button
              ref={generatePreviewButtonRef}
              type="button"
              className="connect"
              disabled={busy || analyzing || Boolean(mappingValidationError)}
              onClick={() => void runPreview()}
            >
              {analyzing ? 'Analisi in corso…' : 'Genera anteprima'}
            </button>
          </div>
        </div>
      )}

      {step === 3 && preview && (
        <div className="csv-step-body">
          <div className="csv-summary-grid">
            <div className="csv-stat">
              <span>Righe dati</span>
              <strong>{preview.rows}</strong>
            </div>
            <div className="csv-stat">
              <span>Nuovi movimenti</span>
              <strong className="positive">{preview.movements.length}</strong>
            </div>
            <div className="csv-stat">
              <span>Trasferimenti rilevati</span>
              <strong className={transferCount > 0 ? 'csv-stat-transfer' : ''}>
                {transferCount}
              </strong>
            </div>
            <div className="csv-stat">
              <span>Già presenti</span>
              <strong>{preview.duplicates}</strong>
            </div>
            <div className="csv-stat">
              <span>Non contabilizzati</span>
              <strong>{preview.skipped}</strong>
            </div>
            <div className="csv-stat">
              <span>Righe con errori</span>
              <strong className={preview.errors.length > 0 ? 'negative' : ''}>
                {preview.errors.length}
              </strong>
            </div>
            <div className="csv-stat">
              <span>Variazione netta</span>
              <strong className={preview.netCents < 0 ? 'negative' : 'positive'}>
                {formatCents(preview.netCents, targetCurrency)}
              </strong>
            </div>
            {previewCategories.length > 0 && (
              <div className="csv-stat">
                <span>Categorizzati</span>
                <strong>
                  {categorizedCount} / {preview.movements.length}
                </strong>
              </div>
            )}
          </div>
          {autoMatchedCount > 0 && (
            <p className="csv-info-banner">
              {expenseTracker
                ? 'Il CSV ha classificato '
                : 'Le regole automatiche hanno classificato '}
              <strong>{autoMatchedCount}</strong>{' '}
              {autoMatchedCount === 1 ? 'movimento' : 'movimenti'}. Puoi modificare la categoria di
              qualsiasi riga prima di confermare.
            </p>
          )}

          {preview.suggestedTransferIds.length > 0 && (
            <p className="csv-info-banner">
              Alcune righe potrebbero essere giroconti: restano spese o entrate finché non scegli
              «Trasferimento» nella riga.
            </p>
          )}

          <p className="csv-helper">
            Conto di destinazione:{' '}
            <strong>
              {selectedAccountName} ({targetCurrency})
            </strong>
            {preview.dateRange && (
              <>
                {' '}
                · Periodo dal <strong>{formatItalianDate(preview.dateRange.from)}</strong> al{' '}
                <strong>{formatItalianDate(preview.dateRange.to)}</strong>
              </>
            )}
            {' · '}File: <strong>{fileName}</strong>
          </p>

          {preview.errors.length > 0 && (
            <div className="csv-errors-box">
              <div className="csv-errors-top">
                <p>
                  Trovate <strong>{preview.errors.length}</strong> righe con problemi (
                  {preview.nonEurCount} con valuta diversa da {targetCurrency},{' '}
                  {preview.malformedCount} non valide).
                </p>
                <label className="csv-checkbox">
                  <input
                    type="checkbox"
                    checked={skipInvalidRows}
                    onChange={(e) => {
                      setSkipInvalidRows(e.target.checked)
                      setManualOverrides((prev) => ({ ...prev, skipInvalidRows: true }))
                      setAppliedSavedProfile(false)
                    }}
                  />
                  <span>
                    Salta righe con errori e importa i {preview.movements.length} movimenti validi
                  </span>
                </label>
              </div>
              {preview.nonEurCount > 0 && (
                <p className="csv-helper">
                  Se il file contiene movimenti di un conto in un’altra valuta, seleziona il conto
                  corrispondente nel passaggio 1 oppure salta le righe con valuta diversa da{' '}
                  {targetCurrency}.
                </p>
              )}
              {!skipInvalidRows && (
                <p className="csv-helper-error">
                  Importazione bloccata: correggi la mappatura/formati, scegli un conto nella valuta
                  corretta oppure attiva l’opzione per saltare le righe con errori.
                </p>
              )}
              <CsvDiagnostics
                errors={preview.errors}
                resetKey={preview}
                open={diagnosticsOpen}
                onToggle={setDiagnosticsOpen}
                expectedCurrency={targetCurrency}
              />
            </div>
          )}

          {preview.movements.length > 0 ? (
            <div className="csv-preview-list">
              <div className="csv-preview-toolbar">
                <label className="csv-search">
                  <span>Filtra anteprima</span>
                  <input
                    type="search"
                    placeholder="Cerca per descrizione o data (es. 2026-01)…"
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value)
                      setPage(1)
                    }}
                  />
                </label>
                <div className="csv-pagination">
                  <span>
                    {filteredMovements.length} di {preview.movements.length} movimenti · Pagina{' '}
                    {safePage} di {totalPages}
                  </span>
                  <button
                    type="button"
                    className="quiet-button"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    Precedente
                  </button>
                  <button
                    type="button"
                    className="quiet-button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  >
                    Successiva
                  </button>
                </div>
              </div>

              <ScrollableTableRegion aria-label="Tabella anteprima movimenti da importare">
                <table className="csv-table">
                  <thead>
                    <tr>
                      <th scope="col" className="csv-col-nowrap">
                        Data
                      </th>
                      <th scope="col">Descrizione</th>
                      <th scope="col" className="csv-col-nowrap">
                        Tipo
                      </th>
                      {previewCategories.length > 0 && <th scope="col">Categoria</th>}
                      <th scope="col" className="num">
                        Importo
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginatedMovements.map((m) => {
                      const original = preview.movements.find((item) => item.id === m.id)
                      const isOverridden = Object.prototype.hasOwnProperty.call(
                        categoryOverrides,
                        m.id,
                      )
                      const isRuleMatched = Boolean(
                        !isOverridden &&
                        original?.categoryId &&
                        original.categoryId === m.categoryId,
                      )
                      return (
                        <tr key={m.id}>
                          <td className="csv-col-nowrap">{formatItalianDate(m.date)}</td>
                          <td>
                            <div>{m.label}</div>
                            {m.notes && <div className="csv-preview-notes">{m.notes}</div>}
                          </td>
                          <td className="csv-col-nowrap">
                            <select
                              aria-label={`Tipo movimento ${m.label}`}
                              className={`csv-kind-select${m.kind === 'transfer' ? ' is-transfer' : ''}`}
                              value={m.kind}
                              disabled={busy}
                              onChange={(e) => {
                                const nextKind = e.target.value as Movement['kind']
                                setKindOverrides((prev) => ({ ...prev, [m.id]: nextKind }))
                              }}
                            >
                              {previewKindOptions(m.cents).map((kind) => (
                                <option key={kind} value={kind}>
                                  {PREVIEW_KIND_LABELS[kind]}
                                </option>
                              ))}
                            </select>
                            {m.kind !== 'transfer' &&
                              preview.suggestedTransferIds.includes(m.id) && (
                                <small className="csv-transfer-hint">Possibile giroconto</small>
                              )}
                          </td>
                          {previewCategories.length > 0 && (
                            <td>
                              <div className="csv-category-cell">
                                <select
                                  aria-label={`Categoria per ${m.label} del ${formatItalianDate(m.date)}`}
                                  value={m.categoryId ?? ''}
                                  onChange={(e) =>
                                    setCategoryOverrides((prev) => ({
                                      ...prev,
                                      [m.id]: e.target.value,
                                    }))
                                  }
                                >
                                  <option value="">Senza categoria</option>
                                  {previewCategories.map((cat) => (
                                    <option key={cat.id} value={cat.id}>
                                      {cat.name}
                                    </option>
                                  ))}
                                </select>
                                {isRuleMatched && (
                                  <span className="rule-auto-badge">
                                    {expenseTracker ? 'Dal CSV' : 'Regola'}
                                  </span>
                                )}
                              </div>
                            </td>
                          )}
                          <td className={`num ${m.cents < 0 ? 'negative' : 'positive'}`}>
                            {formatCents(m.cents, targetCurrency)}
                          </td>
                        </tr>
                      )
                    })}
                    {paginatedMovements.length === 0 && (
                      <tr>
                        <td colSpan={previewCategories.length > 0 ? 5 : 4}>
                          Nessun movimento corrisponde al filtro inserito.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </ScrollableTableRegion>
            </div>
          ) : (
            <p className="csv-helper">
              Nessun nuovo movimento {targetCurrency} valido da importare (tutti duplicati, non
              contabilizzati o con errori).
            </p>
          )}

          <div className="csv-actions">
            <button
              type="button"
              className="connect"
              disabled={!canConfirm}
              onClick={() => void handleConfirm()}
            >
              Conferma importazione ({preview.movements.length} movimenti)
            </button>
            <div className="csv-actions-secondary">
              <button
                type="button"
                className="quiet-button"
                disabled={busy}
                onClick={() => {
                  mappingFocusHandoff.arm()
                  setStep(2)
                }}
              >
                Modifica mappatura
              </button>
              <button type="button" className="quiet-button" disabled={busy} onClick={resetWizard}>
                Annulla
              </button>
            </div>
          </div>
        </div>
      )}

      <p className="csv-footnote">
        Verifica la copertura e i saldi con l’estratto originale. Tutti i dati, le mappature salvate
        e lo storico dei batch restano cifrati localmente.
      </p>
    </article>
  )
}
