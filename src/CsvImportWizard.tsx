import { useMemo, useRef, useState } from 'react'
import {
  detectDelimiter,
  detectHeaderRow,
  indicesToColumnMapping,
  parseCsvRows,
  prepareHistoryWithOptions,
} from './historyImport'
import type { CsvColumnIndices, CsvImportResult, RawCsvRow } from './historyImport'
import {
  createEmptyManualOverrides,
  hasManualOverrides,
  resolveRowSettings,
} from './csvWizardState'
import type { ManualOverrides } from './csvWizardState'
import type {
  Account,
  CsvDateFormat,
  CsvDelimiter,
  CsvNumberFormat,
  Movement,
  SavedImportProfile,
} from './ledgerVault'

const MAX_CSV_BYTES = 5_000_000
const PAGE_SIZE = 20

const money = (cents: number) =>
  new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(cents / 100)

const DELIMITER_LABELS: Record<CsvDelimiter, string> = {
  ',': 'Virgola (,)',
  ';': 'Punto e virgola (;)',
  '\t': 'Tabulazione (Tab)',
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
}

type Props = {
  accounts: Account[]
  existingMovements: Movement[]
  savedMappings?: Record<string, SavedImportProfile>
  busy: boolean
  onConfirmImport: (params: {
    account: string
    fileName: string
    movements: Movement[]
    profile: SavedImportProfile
  }) => Promise<boolean>
}

export function CsvImportWizard({
  accounts,
  existingMovements,
  savedMappings,
  busy,
  onConfirmImport,
}: Props) {
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [account, setAccount] = useState<string>(accounts[0]?.id ?? '')
  const [fileName, setFileName] = useState('')
  const [rawText, setRawText] = useState('')
  const [delimiter, setDelimiter] = useState<CsvDelimiter>(',')
  const [detectedDelimiter, setDetectedDelimiter] = useState<CsvDelimiter>(',')
  const [rawRows, setRawRows] = useState<RawCsvRow[]>([])
  const [headerRow, setHeaderRow] = useState(0)
  const [columns, setColumns] = useState<CsvColumnIndices>(EMPTY_INDICES)
  const [dateFormat, setDateFormat] = useState<CsvDateFormat>('YYYY-MM-DD')
  const [numberFormat, setNumberFormat] = useState<CsvNumberFormat>('1.234,56')
  const [defaultCurrency, setDefaultCurrency] = useState<'EUR' | ''>('EUR')
  const [skipInvalidRows, setSkipInvalidRows] = useState(true)
  const [appliedSavedProfile, setAppliedSavedProfile] = useState(false)
  const [manualOverrides, setManualOverrides] = useState<ManualOverrides>(createEmptyManualOverrides)
  const [wizardError, setWizardError] = useState('')
  const [analyzing, setAnalyzing] = useState(false)
  const [preview, setPreview] = useState<CsvImportResult>()
  const [searchQuery, setSearchQuery] = useState('')
  const [page, setPage] = useState(1)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const selectedAccountId = accounts.some(a => a.id === account) ? account : (accounts[0]?.id ?? '')
  const selectedAccountName = accounts.find(a => a.id === selectedAccountId)?.name ?? 'Conto'
  const savedProfileForAccount = savedMappings?.[selectedAccountId]
  const manualEditsActive = hasManualOverrides(manualOverrides)
  const headers = rawRows[headerRow]?.cells ?? []

  function initializeFromRows(
    rows: RawCsvRow[],
    chosenHeaderRow: number,
    options?: {
      saved?: SavedImportProfile
      preserveOverrides?: boolean
    },
  ) {
    const resolved = resolveRowSettings({
      rows,
      chosenHeaderRow,
      saved: options?.saved,
      current: options?.preserveOverrides
        ? { columns, dateFormat, numberFormat, defaultCurrency, skipInvalidRows }
        : undefined,
      overrides: options?.preserveOverrides ? manualOverrides : undefined,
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
    setWizardError('')
    setPreview(undefined)
    if (!file) return
    if (!file.size || file.size > MAX_CSV_BYTES) {
      setWizardError('Seleziona un file CSV non vuoto fino a 5 MB.')
      return
    }
    try {
      const text = await file.text()
      const detected = detectDelimiter(text)
      const saved = savedMappings?.[selectedAccountId]
      const activeDelimiter = saved?.delimiter ?? detected
      const rows = parseCsvRows(text, activeDelimiter)
      if (rows.length < 2) {
        setWizardError('Il file CSV contiene troppo poche righe per essere importato.')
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
      setWizardError(err instanceof Error ? err.message : 'Impossibile leggere il file CSV.')
    }
  }

  function handleAccountChange(nextAccountId: string) {
    setAccount(nextAccountId)
    setPreview(undefined)
    setWizardError('')
    if (!rawText) return
    try {
      const saved = savedMappings?.[nextAccountId]
      const activeDelimiter = saved?.delimiter ?? detectedDelimiter
      const rows = parseCsvRows(rawText, activeDelimiter)
      const chosenHeader =
        saved && saved.headerRow >= 0 && saved.headerRow < rows.length - 1
          ? saved.headerRow
          : detectHeaderRow(rows)
      setDelimiter(activeDelimiter)
      setRawRows(rows)
      setManualOverrides(createEmptyManualOverrides())
      initializeFromRows(rows, chosenHeader, { saved })
    } catch (err) {
      setWizardError(err instanceof Error ? err.message : 'Errore nella rilettura del CSV.')
    }
  }

  function handleDelimiterChange(nextDelimiter: CsvDelimiter) {
    setDelimiter(nextDelimiter)
    setWizardError('')
    setPreview(undefined)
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
      setWizardError(err instanceof Error ? err.message : 'Errore nel parsing con il delimitatore scelto.')
    }
  }

  function handleHeaderRowChange(nextHeaderRow: number) {
    setWizardError('')
    setPreview(undefined)
    initializeFromRows(rawRows, nextHeaderRow, {
      saved: manualEditsActive ? undefined : savedProfileForAccount,
      preserveOverrides: true,
    })
  }

  function handleReapplySavedProfile() {
    const saved = savedMappings?.[selectedAccountId]
    if (!saved || !rawText) return
    setWizardError('')
    setPreview(undefined)
    try {
      const rows = parseCsvRows(rawText, saved.delimiter)
      const chosenHeader =
        saved.headerRow >= 0 && saved.headerRow < rows.length - 1
          ? saved.headerRow
          : detectHeaderRow(rows)
      setDelimiter(saved.delimiter)
      setRawRows(rows)
      setManualOverrides(createEmptyManualOverrides())
      initializeFromRows(rows, chosenHeader, { saved })
    } catch (err) {
      setWizardError(err instanceof Error ? err.message : 'Errore nell’applicazione del profilo salvato.')
    }
  }

  const mappingValidationError = useMemo(() => {
    if (columns.date < 0) return 'Seleziona la colonna Data per continuare.'
    if (columns.label < 0) return 'Seleziona la colonna Descrizione per continuare.'
    if (columns.amount < 0 && columns.debit < 0 && columns.credit < 0) {
      return 'Seleziona la colonna Importo oppure almeno una tra Addebito e Accredito.'
    }
    if (columns.currency < 0 && defaultCurrency !== 'EUR') {
      return 'Mappa la colonna Valuta oppure attiva EUR come valuta predefinita.'
    }
    return ''
  }, [columns, defaultCurrency])

  async function runPreview() {
    setWizardError('')
    if (mappingValidationError) {
      setWizardError(mappingValidationError)
      return
    }
    setAnalyzing(true)
    try {
      const result = await prepareHistoryWithOptions(rawText, selectedAccountId, existingMovements, {
        delimiter,
        headerRow,
        dateFormat,
        numberFormat,
        defaultCurrency,
        columns,
      })
      setPreview(result)
      setSearchQuery('')
      setPage(1)
      setStep(3)
    } catch (err) {
      setWizardError(err instanceof Error ? err.message : 'Errore durante l’analisi del CSV.')
    } finally {
      setAnalyzing(false)
    }
  }

  function resetWizard() {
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
    setWizardError('')
    setAppliedSavedProfile(false)
    setManualOverrides(createEmptyManualOverrides())
    setSearchQuery('')
    setPage(1)
  }

  const filteredMovements = useMemo(() => {
    if (!preview) return []
    const q = searchQuery.trim().toLowerCase()
    if (!q) return preview.movements
    return preview.movements.filter(
      m => m.label.toLowerCase().includes(q) || m.date.includes(q),
    )
  }, [preview, searchQuery])

  const totalPages = Math.max(1, Math.ceil(filteredMovements.length / PAGE_SIZE))
  const safePage = Math.min(page, totalPages)
  const paginatedMovements = filteredMovements.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)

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
      movements: preview.movements,
      profile,
    })
    if (saved) {
      resetWizard()
    }
  }

  const columnSelect = (
    label: string,
    fieldKey: keyof CsvColumnIndices,
    required = false,
  ) => (
    <label key={fieldKey}>
      <span>
        {label}
        {required ? ' *' : ''}
      </span>
      <select
        name={`col-${fieldKey}`}
        value={columns[fieldKey]}
        onChange={e => {
          const nextValue = Number(e.target.value)
          setColumns(prev => ({ ...prev, [fieldKey]: nextValue }))
          setManualOverrides(prev => ({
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
          <h2>Importa storico movimenti (CSV)</h2>
          <p>
            Importazione guidata in 3 passaggi: rileva delimitatore e intestazioni, mappa le colonne bancarie e verifica ogni movimento prima di salvare.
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
          <button type="button" disabled={busy} onClick={() => setStep(1)}>
            <span>1</span> Impostazione file
          </button>
        </li>
        <li className={step === 2 ? 'active' : step > 2 ? 'done' : ''}>
          <button type="button" disabled={busy || rawRows.length < 2} onClick={() => setStep(2)}>
            <span>2</span> Mappatura colonne
          </button>
        </li>
        <li className={step === 3 ? 'active' : ''}>
          <button type="button" disabled={busy || !preview} onClick={() => preview && setStep(3)}>
            <span>3</span> Anteprima e conferma
          </button>
        </li>
      </ol>

      {wizardError && <p className="csv-alert" role="alert">{wizardError}</p>}

      {step === 1 && (
        <div className="csv-step-body">
          <div className="csv-controls-grid">
            <label>
              <span>Conto di importazione</span>
              <select
                name="account"
                value={selectedAccountId}
                onChange={e => handleAccountChange(e.target.value)}
              >
                {accounts.map(a => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
            </label>
            <label>
              <span>Estratto CSV (max 5 MB)</span>
              <input
                ref={fileInputRef}
                type="file"
                name="history"
                accept=".csv,text/csv,.txt"
                onChange={e => void handleFileChange(e.target.files?.[0])}
              />
            </label>
          </div>

          {rawRows.length > 0 && (
            <>
              {(appliedSavedProfile || savedProfileForAccount) && (
                <div className="csv-info-banner csv-banner-row">
                  <p>
                    {appliedSavedProfile
                      ? <>Profilo salvato per <strong>{selectedAccountName}</strong> applicato automaticamente. Puoi modificare qualsiasi impostazione prima di continuare.</>
                      : <>Modifiche manuali attive per <strong>{selectedAccountName}</strong>. Le colonne e i formati scelti vengono mantenuti se cambi delimitatore o intestazione.</>}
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
                    onChange={e => handleDelimiterChange(e.target.value as CsvDelimiter)}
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
                    onChange={e => handleHeaderRowChange(Number(e.target.value))}
                  >
                    {rawRows.slice(0, 25).map((r, idx) => (
                      <option key={idx} value={idx}>
                        Riga {r.lineNumber} ({r.cells.length} col.) — {r.cells.slice(0, 3).join(' | ').slice(0, 60)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="csv-raw-preview">
                <p className="csv-helper">
                  File caricato: <strong>{fileName}</strong> ({rawRows.length} righe non vuote). Clicca una riga per impostarla come intestazione:
                </p>
                <div className="csv-table-scroll">
                  <table className="csv-table">
                    <thead>
                      <tr>
                        <th>Riga</th>
                        <th>Stato</th>
                        <th>Contenuto (prime colonne)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rawRows.slice(0, 15).map((r, idx) => {
                        const isHeader = idx === headerRow
                        const isPreamble = idx < headerRow
                        return (
                          <tr
                            key={idx}
                            className={isHeader ? 'csv-row-header' : isPreamble ? 'csv-row-preamble' : ''}
                            onClick={() => handleHeaderRowChange(idx)}
                            style={{ cursor: 'pointer' }}
                          >
                            <td>{r.lineNumber}</td>
                            <td>
                              {isHeader ? 'Intestazione' : isPreamble ? 'Preambolo ignorato' : 'Dati'}
                            </td>
                            <td>{r.cells.slice(0, 6).join(' · ')}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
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
                {appliedSavedProfile
                  ? <>Mappatura e formati precompilati dall’ultima importazione confermata su <strong>{selectedAccountName}</strong>.</>
                  : <>Modifiche manuali attive su <strong>{selectedAccountName}</strong>. Puoi riapplicare in qualsiasi momento il profilo salvato.</>}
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
          </div>

          <h3>Formati e gestione errori</h3>
          <div className="csv-controls-grid">
            <label>
              <span>Formato data</span>
              <select
                name="dateFormat"
                value={dateFormat}
                onChange={e => {
                  setDateFormat(e.target.value as CsvDateFormat)
                  setManualOverrides(prev => ({ ...prev, dateFormat: true }))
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
                onChange={e => {
                  setNumberFormat(e.target.value as CsvNumberFormat)
                  setManualOverrides(prev => ({ ...prev, numberFormat: true }))
                  setAppliedSavedProfile(false)
                }}
              >
                <option value="1.234,56">1.234,56 (europeo)</option>
                <option value="1,234.56">1,234.56 (anglosassone)</option>
              </select>
            </label>
          </div>

          <div className="csv-checkboxes">
            <label className="csv-checkbox">
              <input
                type="checkbox"
                checked={defaultCurrency === 'EUR'}
                onChange={e => {
                  setDefaultCurrency(e.target.checked ? 'EUR' : '')
                  setManualOverrides(prev => ({ ...prev, defaultCurrency: true }))
                  setAppliedSavedProfile(false)
                }}
              />
              <span>Usa EUR come valuta predefinita quando la colonna Valuta non è mappata</span>
            </label>
            <label className="csv-checkbox">
              <input
                type="checkbox"
                checked={skipInvalidRows}
                onChange={e => {
                  setSkipInvalidRows(e.target.checked)
                  setManualOverrides(prev => ({ ...prev, skipInvalidRows: true }))
                  setAppliedSavedProfile(false)
                }}
              />
              <span>Salta righe non-EUR o non valide e importa i movimenti EUR validi</span>
            </label>
          </div>

          {mappingValidationError && <p className="csv-helper-error">{mappingValidationError}</p>}

          <div className="csv-actions">
            <button type="button" className="quiet-button" disabled={busy || analyzing} onClick={() => setStep(1)}>
              Indietro
            </button>
            <button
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
              <span>Già presenti</span>
              <strong>{preview.duplicates}</strong>
            </div>
            <div className="csv-stat">
              <span>Non contabilizzati</span>
              <strong>{preview.skipped}</strong>
            </div>
            <div className="csv-stat">
              <span>Righe con errori</span>
              <strong className={preview.errors.length > 0 ? 'negative' : ''}>{preview.errors.length}</strong>
            </div>
            <div className="csv-stat">
              <span>Variazione netta</span>
              <strong className={preview.netCents < 0 ? 'negative' : 'positive'}>
                {money(preview.netCents)}
              </strong>
            </div>
          </div>

          <p className="csv-helper">
            Conto di destinazione: <strong>{selectedAccountName}</strong>
            {preview.dateRange && (
              <> · Periodo dal <strong>{preview.dateRange.from}</strong> al <strong>{preview.dateRange.to}</strong></>
            )}
            {' · '}File: <strong>{fileName}</strong>
          </p>

          {preview.errors.length > 0 && (
            <div className="csv-errors-box">
              <div className="csv-errors-top">
                <p>
                  Trovate <strong>{preview.errors.length}</strong> righe con problemi ({preview.nonEurCount} non-EUR, {preview.malformedCount} non valide).
                </p>
                <label className="csv-checkbox">
                  <input
                    type="checkbox"
                    checked={skipInvalidRows}
                    onChange={e => {
                      setSkipInvalidRows(e.target.checked)
                      setManualOverrides(prev => ({ ...prev, skipInvalidRows: true }))
                      setAppliedSavedProfile(false)
                    }}
                  />
                  <span>Salta righe con errori e importa i {preview.movements.length} movimenti validi</span>
                </label>
              </div>
              {!skipInvalidRows && (
                <p className="csv-helper-error">
                  Importazione bloccata: correggi la mappatura/formati oppure attiva l’opzione per saltare le righe non-EUR e non valide.
                </p>
              )}
              <details className="csv-diagnostics">
                <summary>
                  Mostra diagnostica righe saltate ({preview.errors.length})
                </summary>
                <div className="csv-table-scroll">
                  <table className="csv-table">
                    <thead>
                      <tr>
                        <th>Riga</th>
                        <th>Colonna</th>
                        <th>Tipo</th>
                        <th>Valore</th>
                        <th>Motivo</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.errors.map((err, i) => (
                        <tr key={`${err.rowNumber}-${err.column}-${i}`}>
                          <td>Riga {err.rowNumber}</td>
                          <td><strong>{err.column}</strong></td>
                          <td>
                            <span className={err.kind === 'non_eur' ? 'csv-badge-warn' : 'csv-badge-err'}>
                              {err.kind === 'non_eur' ? 'Non EUR' : 'Non valida'}
                            </span>
                          </td>
                          <td><code>{err.rawValue || '—'}</code></td>
                          <td>{err.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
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
                    onChange={e => {
                      setSearchQuery(e.target.value)
                      setPage(1)
                    }}
                  />
                </label>
                <div className="csv-pagination">
                  <span>
                    {filteredMovements.length} di {preview.movements.length} movimenti · Pagina {safePage} di {totalPages}
                  </span>
                  <button
                    type="button"
                    className="quiet-button"
                    disabled={safePage <= 1}
                    onClick={() => setPage(p => Math.max(1, p - 1))}
                  >
                    Precedente
                  </button>
                  <button
                    type="button"
                    className="quiet-button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                  >
                    Successiva
                  </button>
                </div>
              </div>

              <div className="csv-table-scroll">
                <table className="csv-table">
                  <thead>
                    <tr>
                      <th className="csv-col-nowrap">Data</th>
                      <th>Descrizione</th>
                      <th className="csv-col-nowrap">Tipo</th>
                      <th className="num">Importo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginatedMovements.map(m => (
                      <tr key={m.id}>
                        <td className="csv-col-nowrap">{m.date}</td>
                        <td>{m.label}</td>
                        <td className="csv-col-nowrap">{m.kind === 'income' ? 'Entrata' : 'Spesa'}</td>
                        <td className={`num ${m.cents < 0 ? 'negative' : 'positive'}`}>
                          {money(m.cents)}
                        </td>
                      </tr>
                    ))}
                    {paginatedMovements.length === 0 && (
                      <tr>
                        <td colSpan={4}>Nessun movimento corrisponde al filtro inserito.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <p className="csv-helper">
              Nessun nuovo movimento EUR valido da importare (tutti duplicati, non contabilizzati o con errori).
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
              <button type="button" className="quiet-button" disabled={busy} onClick={() => setStep(2)}>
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
        Verifica la copertura e i saldi con l’estratto originale. Tutti i dati, le mappature salvate e lo storico dei batch restano cifrati localmente.
      </p>
    </article>
  )
}
