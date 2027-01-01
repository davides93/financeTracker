import type {
  Category,
  CsvColumnMapping,
  CsvDateFormat,
  CsvDelimiter,
  CsvNumberFormat,
  ImportBatch,
  Ledger,
  Movement,
  PayeeRule,
  SavedImportProfile,
} from './ledgerVault'
import { matchPreparedPayeeRule, preparePayeeRules } from './categoriesBudgets.ts'
import { isOppositeLeg } from './ledgerOperations.ts'
import { MAX_MOVEMENT_NOTES_LENGTH } from './transactionTags.ts'
import { normalizeCurrency, SUPPORTED_CURRENCIES } from './formatters.ts'

export type RawCsvRow = {
  lineNumber: number
  cells: string[]
}

export type CsvColumnIndices = {
  date: number
  label: number
  amount: number
  debit: number
  credit: number
  currency: number
  fee: number
  state: number
  type: number
  externalId: number
  notes: number
}

export type CsvRowError = {
  rowNumber: number
  column: string
  reason: string
  kind: 'non_eur' | 'malformed'
  rawValue: string
}

export type CsvImportOptions = {
  expenseTracker?: boolean
  delimiter?: CsvDelimiter
  headerRow?: number
  dateFormat?: CsvDateFormat
  numberFormat?: CsvNumberFormat
  expectedCurrency?: string
  defaultCurrency?: string
  columns?: Partial<CsvColumnIndices>
  rawRows?: RawCsvRow[]
  payeeRules?: PayeeRule[]
  categories?: Category[]
}

export type CsvImportResult = {
  movements: Movement[]
  newCategories?: Category[]
  errors: CsvRowError[]
  nonEurCount: number
  malformedCount: number
  skipped: number
  duplicates: number
  transferCount: number
  suggestedTransferIds: string[]
  rows: number
  netCents: number
  dateRange: { from: string; to: string } | null
}

const TRANSFER_KEYWORD_PATTERN =
  /\b(?:transfers?|trasferiment[oi]|girocont[oi]|top[\s_-]?up|ricaric[ae]|bonifico\s+interno)\b/i

// Words used only for moving one's own money.
const OWN_TRANSFER_PATTERN = /\b(?:girocont[oi]|girofond[oi])\b/i

// Looks like a transfer: enough to propose it, not to decide it (rent or a phone top-up use the same words).
export function isTransferCsvRow(typeVal: string, label: string): boolean {
  return TRANSFER_KEYWORD_PATTERN.test(typeVal) || TRANSFER_KEYWORD_PATTERN.test(label)
}

export function classifyCsvMovementKind(
  cents: number,
  typeVal: string,
  label: string,
  hasCounterpart = false,
): Movement['kind'] {
  if (OWN_TRANSFER_PATTERN.test(typeVal) || OWN_TRANSFER_PATTERN.test(label)) return 'transfer'
  if (hasCounterpart && isTransferCsvRow(typeVal, label)) return 'transfer'
  return cents < 0 ? 'expense' : 'income'
}

// The sign is the bank's: a type that contradicts it is not offered.
export function previewKindOptions(cents: number): Movement['kind'][] {
  if (cents > 0) return ['transfer', 'income']
  if (cents < 0) return ['transfer', 'expense']
  return ['transfer', 'expense', 'income']
}

export const DATE_SAMPLE_LIMIT = 30
export const NUMBER_SAMPLE_LIMIT = 40

const DELIMITERS: CsvDelimiter[] = [';', ',', '\t']

const HEADER_SYNONYMS: Record<keyof CsvColumnMapping, string[]> = {
  date: [
    'data',
    'date',
    'completed date',
    'started date',
    'data contabile',
    'data valuta',
    'data operazione',
    'data movimento',
    'booking date',
    'value date',
    'transaction date',
  ],
  label: [
    'descrizione',
    'description',
    'causale',
    'dettagli',
    'details',
    'merchant',
    'beneficiario',
    'descrizione operazione',
    'payee',
    'narrative',
    'motivo',
  ],
  amount: ['importo', 'amount', 'importo eur', 'importo (eur)', 'valore', 'totale', 'amount (eur)'],
  debit: ['addebito', 'addebiti', 'dare', 'uscite', 'uscita', 'debit', 'outflow', 'spesa'],
  credit: ['accredito', 'accrediti', 'avere', 'entrate', 'entrata', 'credit', 'inflow', 'incasso'],
  currency: ['valuta', 'currency', 'divisa', 'curr'],
  fee: ['commissione', 'commissioni', 'fee', 'fees', 'spese bancarie'],
  state: ['state', 'stato', 'status'],
  type: ['type', 'tipo', 'tipologia', 'categoria'],
  externalId: ['id', 'transaction id', 'id transazione', 'riferimento', 'reference', 'cro', 'trn'],
  notes: ['memo', 'note', 'notes', 'commento', 'annotazioni'],
}

export function stripBom(text: string): string {
  return text.replace(/^\uFEFF/, '')
}

export function parseCsvRows(text: string, delimiter: CsvDelimiter): RawCsvRow[] {
  const clean = stripBom(text)
  const result: RawCsvRow[] = []
  let row: string[] = []
  let value = ''
  let quoted = false
  let lineNumber = 1
  let rowStartLine = 1

  for (let i = 0; i < clean.length; i++) {
    const c = clean[i]
    if (c === '"') {
      if (quoted && clean[i + 1] === '"') {
        value += '"'
        i++
      } else if (quoted || !value) {
        quoted = !quoted
      } else {
        throw new Error(`Virgolette non valide alla riga ${lineNumber} del CSV.`)
      }
    } else if (!quoted && (c === delimiter || c === '\n' || c === '\r')) {
      row.push(value.trim())
      value = ''
      if (c !== delimiter) {
        if (row.some(Boolean)) {
          result.push({ lineNumber: rowStartLine, cells: row })
        }
        row = []
        if (c === '\r' && clean[i + 1] === '\n') i++
        lineNumber++
        rowStartLine = lineNumber
      }
    } else {
      if (c === '\n') lineNumber++
      value += c
    }
  }
  if (quoted) throw new Error(`Campo CSV con virgolette non chiuse alla riga ${rowStartLine}.`)
  row.push(value.trim())
  if (row.some(Boolean)) {
    result.push({ lineNumber: rowStartLine, cells: row })
  }
  return result
}

export function detectDelimiter(text: string): CsvDelimiter {
  const sampleLines: string[] = []
  let pos = text.charCodeAt(0) === 0xfeff ? 1 : 0
  while (pos < text.length && sampleLines.length < 30) {
    const nl = text.indexOf('\n', pos)
    const lineEnd =
      nl === -1 ? text.length : nl > pos && text.charCodeAt(nl - 1) === 13 ? nl - 1 : nl
    const line = text.slice(pos, lineEnd)
    if (line.trim().length > 0) {
      sampleLines.push(line)
    }
    if (nl === -1) break
    pos = nl + 1
  }
  if (sampleLines.length === 0) return ','

  let bestDelimiter: CsvDelimiter = ','
  let bestScore = -1

  for (const delimiter of DELIMITERS) {
    const counts: number[] = []
    for (const line of sampleLines) {
      let inQuotes = false
      let count = 0
      for (let i = 0; i < line.length; i++) {
        const c = line[i]
        if (c === '"') inQuotes = !inQuotes
        else if (!inQuotes && c === delimiter) count++
      }
      if (count > 0) counts.push(count)
    }
    if (counts.length === 0) continue
    // Find the most frequent column count (handles preamble lines with fewer delimiters)
    const freq = new Map<number, number>()
    for (const n of counts) freq.set(n, (freq.get(n) ?? 0) + 1)
    let modeCount = 0
    let modeCols = 0
    for (const [cols, occurrences] of freq.entries()) {
      if (occurrences > modeCount || (occurrences === modeCount && cols > modeCols)) {
        modeCount = occurrences
        modeCols = cols
      }
    }
    const score = modeCount * (modeCols + 1)
    if (score > bestScore) {
      bestScore = score
      bestDelimiter = delimiter
    }
  }
  return bestDelimiter
}

function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

function headerMatchesSynonyms(cell: string, synonyms: string[]): boolean {
  const norm = normalizeHeader(cell)
  if (!norm) return false
  return synonyms.some((s) => norm === s || norm.includes(s))
}

export function detectHeaderRow(rows: RawCsvRow[]): number {
  if (rows.length === 0) return 0
  const maxScan = Math.min(rows.length, 25)
  const allSynonyms = Object.values(HEADER_SYNONYMS).flat()

  let bestIndex = 0
  let bestScore = -1

  for (let i = 0; i < maxScan; i++) {
    const cells = rows[i].cells
    if (cells.length < 2) continue

    let keywordMatches = 0
    for (const cell of cells) {
      if (headerMatchesSynonyms(cell, allSynonyms)) keywordMatches++
    }

    // Check how many subsequent rows share the same column count
    let matchingFollowing = 0
    const lookAhead = Math.min(rows.length, i + 8)
    for (let j = i + 1; j < lookAhead; j++) {
      if (rows[j].cells.length === cells.length) matchingFollowing++
    }

    // Penalize rows that look like data (containing dates or pure numbers)
    let dataLikeCells = 0
    for (const cell of cells) {
      if (
        /^\d{4}-\d{2}-\d{2}/.test(cell) ||
        /^\d{1,2}\/\d{1,2}\/\d{4}/.test(cell) ||
        /^[+-]?\d+[.,]\d{2}$/.test(cell)
      ) {
        dataLikeCells++
      }
    }

    const score =
      keywordMatches * 10 + matchingFollowing * 2 + (cells.length >= 3 ? 2 : 0) - dataLikeCells * 5
    if (score > bestScore) {
      bestScore = score
      bestIndex = i
    }
  }
  return bestIndex
}

function findHeader(normalized: string[], synonyms: string[], used: Set<number>): number {
  // First pass: exact match
  for (const syn of synonyms) {
    const idx = normalized.findIndex((h, i) => !used.has(i) && h === syn)
    if (idx >= 0) return idx
  }
  // Second pass: substring match
  for (const syn of synonyms) {
    if (syn.length < 4) continue
    const idx = normalized.findIndex((h, i) => !used.has(i) && h.includes(syn))
    if (idx >= 0) return idx
  }
  return -1
}

// "memo" used to be a description synonym. Returns the Memo column that older imports
// used as description, so their duplicate fingerprints can still be recognized.
function legacyMemoLabelColumn(headers: string[]): number {
  const normalized = headers.map(normalizeHeader)
  const date = findHeader(normalized, HEADER_SYNONYMS.date, new Set())
  const synonyms = [...HEADER_SYNONYMS.label]
  synonyms.splice(synonyms.indexOf('payee'), 0, 'memo')
  const label = findHeader(normalized, synonyms, new Set([date]))
  return normalized[label]?.includes('memo') ? label : -1
}

export function guessColumnIndices(headers: string[]): CsvColumnIndices {
  const normalized = headers.map(normalizeHeader)
  const used = new Set<number>()

  const findMatch = (field: keyof CsvColumnMapping): number => {
    const idx = findHeader(normalized, HEADER_SYNONYMS[field], used)
    if (idx >= 0) used.add(idx)
    return idx
  }

  const date = findMatch('date')
  let label = findMatch('label')
  const amount = findMatch('amount')
  const debit = findMatch('debit')
  const credit = findMatch('credit')
  const currency = findMatch('currency')
  const fee = findMatch('fee')
  const state = findMatch('state')
  const type = findMatch('type')
  const externalId = findMatch('externalId')
  let notes = findMatch('notes')

  if (label < 0 && notes >= 0) {
    label = notes
    notes = -1
  }

  return {
    date,
    label,
    amount,
    debit,
    credit,
    currency,
    fee,
    state,
    type,
    externalId,
    notes,
  }
}

export function indicesToColumnMapping(
  headers: string[],
  indices: Omit<CsvColumnIndices, 'notes'> & { notes?: number },
): CsvColumnMapping {
  const nameAt = (idx: number) => (idx >= 0 && idx < headers.length ? headers[idx] : undefined)
  return {
    date: nameAt(indices.date) ?? '',
    label: nameAt(indices.label) ?? '',
    amount: nameAt(indices.amount),
    debit: nameAt(indices.debit),
    credit: nameAt(indices.credit),
    currency: nameAt(indices.currency),
    fee: nameAt(indices.fee),
    state: nameAt(indices.state),
    type: nameAt(indices.type),
    externalId: nameAt(indices.externalId),
    notes: nameAt(indices.notes ?? -1),
  }
}

export function applySavedColumnMapping(
  headers: string[],
  saved: CsvColumnMapping,
): CsvColumnIndices {
  const guessed = guessColumnIndices(headers)
  const normalized = headers.map(normalizeHeader)

  const resolve = (savedName: string | undefined, fallback: number): number => {
    if (savedName === undefined) return -1
    if (!savedName) return fallback
    const target = normalizeHeader(savedName)
    const exact = normalized.findIndex((h) => h === target)
    return exact >= 0 ? exact : fallback
  }

  return {
    date: resolve(saved.date, guessed.date),
    label: resolve(saved.label, guessed.label),
    amount: resolve(saved.amount, guessed.amount),
    debit: resolve(saved.debit, guessed.debit),
    credit: resolve(saved.credit, guessed.credit),
    currency: resolve(saved.currency, guessed.currency),
    fee: resolve(saved.fee, guessed.fee),
    state: resolve(saved.state, guessed.state),
    type: resolve(saved.type, guessed.type),
    externalId: resolve(saved.externalId, guessed.externalId),
    notes: resolve(saved.notes, guessed.notes),
  }
}

export function collectDateSamples(
  rows: RawCsvRow[],
  dateColumn: number,
  startIndex = 0,
  limit = DATE_SAMPLE_LIMIT,
): string[] {
  if (dateColumn < 0 || limit <= 0) return []
  const samples: string[] = []
  const begin = Math.max(0, startIndex)
  for (let i = begin; i < rows.length; i++) {
    const value = rows[i].cells[dateColumn] ?? ''
    if (value) {
      samples.push(value)
      if (samples.length >= limit) break
    }
  }
  return samples
}

export function collectNumberSamples(
  rows: RawCsvRow[],
  cols: Pick<CsvColumnIndices, 'amount' | 'debit' | 'credit'>,
  startIndex = 0,
  limit = NUMBER_SAMPLE_LIMIT,
): string[] {
  if (limit <= 0 || (cols.amount < 0 && cols.debit < 0 && cols.credit < 0)) return []
  const samples: string[] = []
  const begin = Math.max(0, startIndex)
  for (let i = begin; i < rows.length; i++) {
    const cells = rows[i].cells
    if (cols.amount >= 0) {
      const value = cells[cols.amount] ?? ''
      if (value) {
        samples.push(value)
        if (samples.length >= limit) break
      }
    }
    if (cols.debit >= 0) {
      const value = cells[cols.debit] ?? ''
      if (value) {
        samples.push(value)
        if (samples.length >= limit) break
      }
    }
    if (cols.credit >= 0) {
      const value = cells[cols.credit] ?? ''
      if (value) {
        samples.push(value)
        if (samples.length >= limit) break
      }
    }
  }
  return samples
}

export function detectDateFormat(sampleValues: string[]): CsvDateFormat {
  let isoHits = 0
  let dmyHits = 0
  let mdyHits = 0

  for (const raw of sampleValues.slice(0, 30)) {
    const token = raw.trim().split(/[ T]/, 1)[0]
    if (!token) continue
    if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(token)) {
      isoHits++
      continue
    }
    const slash = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(token)
    if (slash) {
      const a = Number(slash[1])
      const b = Number(slash[2])
      if (a > 12 && b <= 12) dmyHits += 3
      else if (b > 12 && a <= 12) mdyHits += 3
      else dmyHits += 1
    }
  }

  if (isoHits >= dmyHits && isoHits >= mdyHits && isoHits > 0) return 'YYYY-MM-DD'
  if (mdyHits > dmyHits) return 'MM/DD/YYYY'
  if (dmyHits > 0) return 'DD/MM/YYYY'
  return 'YYYY-MM-DD'
}

const SYMBOL_CURRENCIES: Record<string, readonly string[]> = {
  '€': ['EUR'],
  $: ['USD', 'CAD', 'AUD', 'NZD', 'SGD', 'HKD', 'MXN', 'ARS', 'CLP', 'COP'],
  '£': ['GBP'],
  '¥': ['JPY', 'CNY'],
  '￥': ['JPY', 'CNY'],
  kr: ['SEK', 'NOK', 'DKK', 'ISK'],
}

// Symbols, "kr" and the codes the app knows, when they stand on their own: "CHF -12.50", "-12,50 kr".
const CURRENCY_MARKS = new RegExp(
  `[€$£¥￥]|(?<![A-Za-z])(?:kr(?:\\.(?!\\d))?|${SUPPORTED_CURRENCIES.map(({ code }) => code).join('|')})(?![A-Za-z])`,
  'g',
)

function withoutCurrencyMarks(raw: string): string {
  return raw.replace(CURRENCY_MARKS, '').replace(/\s/g, '')
}

export function detectNumberFormat(sampleValues: string[]): CsvNumberFormat {
  let euScore = 0
  let usScore = 0

  for (const raw of sampleValues.slice(0, 40)) {
    const cleaned = withoutCurrencyMarks(raw)
    if (!cleaned) continue
    if (/^[+-]?\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(cleaned)) euScore += 4
    else if (/^[+-]?\d{1,3}(?:,\d{3})+\.\d{1,2}$/.test(cleaned)) usScore += 4
    else if (/^[+-]?\d+,\d{1,2}$/.test(cleaned)) euScore += 2
    else if (/^[+-]?\d+\.\d{1,2}$/.test(cleaned)) usScore += 2
  }

  return euScore > usScore ? '1.234,56' : '1,234.56'
}

export function parseFormattedDate(raw: string, format: CsvDateFormat): string | null {
  const token = raw.trim().split(/[ T]/, 1)[0]
  if (!token) return null

  let year: number
  let month: number
  let day: number

  if (format === 'YYYY-MM-DD') {
    const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(token)
    if (!match) return null
    year = Number(match[1])
    month = Number(match[2])
    day = Number(match[3])
  } else {
    const match = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(token)
    if (!match) return null
    if (format === 'DD/MM/YYYY') {
      day = Number(match[1])
      month = Number(match[2])
      year = Number(match[3])
    } else {
      month = Number(match[1])
      day = Number(match[2])
      year = Number(match[3])
    }
  }

  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900 || year > 2100) return null
  const utc = new Date(Date.UTC(year, month - 1, day))
  if (
    !Number.isFinite(+utc) ||
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    return null
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function parseFormattedMoney(raw: string, format: CsvNumberFormat): number {
  const cleaned = withoutCurrencyMarks(raw)
  if (!cleaned) return NaN

  let normalized: string
  if (format === '1.234,56') {
    if (!/^[+-]?(?:\d{1,3}(?:\.\d{3})+|\d{1,9})(?:,\d{1,2})?$/.test(cleaned)) return NaN
    normalized = cleaned.replace(/\./g, '').replace(',', '.')
  } else {
    if (!/^[+-]?(?:\d{1,3}(?:,\d{3})+|\d{1,9})(?:\.\d{1,2})?$/.test(cleaned)) return NaN
    normalized = cleaned.replace(/,/g, '')
  }

  const num = Number(normalized)
  if (!Number.isFinite(num) || Math.abs(num) > 999_999_999.99) return NaN
  const cents = Math.round(num * 100)
  return Number.isSafeInteger(cents) ? cents : NaN
}

/** The currency symbol or code written in an amount that cannot belong to an account in `currency`. */
function foreignCurrencySymbol(raw: string, currency: string): string | undefined {
  return raw
    .match(CURRENCY_MARKS)
    ?.find((mark) => !(SYMBOL_CURRENCIES[mark.replace('.', '')] ?? [mark]).includes(currency))
}

export function headerLabel(headers: string[], index: number, fallback: string): string {
  if (index >= 0 && index < headers.length && headers[index].trim()) {
    return headers[index].trim()
  }
  return fallback
}

const encoder = new TextEncoder()
export const HASH_CHUNK_SIZE = 256

async function movementId(account: string, identity: unknown[]) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(JSON.stringify([account, identity])),
  )
  return (
    'csv-' +
    Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  )
}

type ImportCandidate = {
  cells: string[]
  rawDateCell: string
  date: string
  label: string
  cents: number
  category?: string
  typeVal: string
  extId: string
  identity: unknown[]
}

export async function prepareHistoryWithOptions(
  text: string,
  account: string,
  existing: Movement[],
  options: CsvImportOptions = {},
): Promise<CsvImportResult> {
  const delimiter = options.delimiter ?? detectDelimiter(text)
  const rawRows = options.rawRows ?? parseCsvRows(text, delimiter)
  const headerRowIndex = options.headerRow ?? detectHeaderRow(rawRows)

  if (headerRowIndex < 0 || headerRowIndex >= rawRows.length) {
    throw new Error('Riga di intestazione non valida nel file CSV.')
  }

  const header = rawRows[headerRowIndex].cells
  if (options.expenseTracker && header.join(',') !== 'Date,Description,Category,Amount,Currency') {
    throw new Error('Il formato del file non corrisponde a Expense Tracker.')
  }
  const dataRows = rawRows.slice(headerRowIndex + 1)
  const guessed = guessColumnIndices(header)
  const cols: CsvColumnIndices = {
    date: options.columns?.date ?? guessed.date,
    label: options.columns?.label ?? guessed.label,
    amount: options.columns?.amount ?? guessed.amount,
    debit: options.columns?.debit ?? guessed.debit,
    credit: options.columns?.credit ?? guessed.credit,
    currency: options.columns?.currency ?? guessed.currency,
    fee: options.columns?.fee ?? guessed.fee,
    state: options.columns?.state ?? guessed.state,
    type: options.columns?.type ?? guessed.type,
    externalId: options.columns?.externalId ?? guessed.externalId,
    notes: options.columns?.notes ?? guessed.notes,
  }

  const hasAmount = cols.amount >= 0
  const hasDebitOrCredit = cols.debit >= 0 || cols.credit >= 0
  const targetCurrency = normalizeCurrency(options.expectedCurrency)
  const defaultCurrency =
    options.defaultCurrency !== undefined
      ? options.defaultCurrency.trim().toUpperCase()
      : targetCurrency

  if (cols.date < 0 || cols.label < 0 || (!hasAmount && !hasDebitOrCredit)) {
    throw new Error(
      'Mappa almeno le colonne Data, Descrizione e Importo (oppure Addebito/Accredito).',
    )
  }
  if (cols.currency < 0 && defaultCurrency !== targetCurrency) {
    throw new Error(
      `Mappa la colonna Valuta oppure attiva ${targetCurrency} come valuta predefinita.`,
    )
  }

  const dateFormat = options.dateFormat ?? detectDateFormat(collectDateSamples(dataRows, cols.date))
  const numberFormat =
    options.numberFormat ?? detectNumberFormat(collectNumberSamples(dataRows, cols))

  const existingIds = new Set(existing.map((m) => m.id))
  const known = new Set(existingIds)
  const validCategoryIds = options.categories
    ? new Set(options.categories.map((c) => c.id))
    : undefined
  const preparedRules = preparePayeeRules(options.payeeRules ?? [], validCategoryIds)
  const categoryByName = new Map(
    (options.categories ?? []).map((category) => [category.name.trim().toLowerCase(), category]),
  )
  const newCategories: Category[] = []
  const occurrences = new Map<string, number>()
  const legacyOccurrences = new Map<string, number>()
  const legacyLabelColumn = legacyMemoLabelColumn(header)
  const candidates: ImportCandidate[] = []
  const movements: Movement[] = []
  const suggestedTransferIds: string[] = []
  // Other accounts' transfers still waiting for their other side; each one can prove a single row.
  const counterparts = existing.filter(
    (m) => m.kind === 'transfer' && !m.transferGroup && m.account !== account,
  )
  for (const mine of existing) {
    if (mine.kind !== 'transfer' || mine.transferGroup || mine.account !== account) continue
    const used = counterparts.findIndex((m) => isOppositeLeg(m, account, mine.cents, mine.date))
    if (used >= 0) counterparts.splice(used, 1)
  }
  const errors: CsvRowError[] = []
  let skipped = 0
  let duplicates = 0
  let nonEurCount = 0
  let malformedCount = 0

  const addError = (
    rowNumber: number,
    column: string,
    reason: string,
    kind: 'non_eur' | 'malformed',
    rawValue: string,
  ) => {
    errors.push({ rowNumber, column, reason, kind, rawValue })
    if (kind === 'non_eur') nonEurCount++
    else malformedCount++
  }

  for (const { lineNumber, cells } of dataRows) {
    if (cells.length !== header.length) {
      addError(
        lineNumber,
        'Struttura riga',
        `Attese ${header.length} colonne, trovate ${cells.length}.`,
        'malformed',
        cells.join(` ${delimiter} `).slice(0, 80),
      )
      continue
    }

    if (cols.state >= 0) {
      const stateVal = cells[cols.state].trim().toUpperCase()
      if (
        stateVal &&
        stateVal !== 'COMPLETED' &&
        stateVal !== 'CONTABILIZZATO' &&
        stateVal !== 'ESEGUITO'
      ) {
        skipped++
        continue
      }
    }

    // Currency validation
    if (cols.currency >= 0) {
      const rawCurrency = cells[cols.currency].trim().toUpperCase()
      const effectiveCurrency = rawCurrency || defaultCurrency
      if (!effectiveCurrency) {
        addError(
          lineNumber,
          headerLabel(header, cols.currency, 'Valuta'),
          'Valuta mancante.',
          'malformed',
          cells[cols.currency],
        )
        continue
      }
      if (effectiveCurrency !== targetCurrency) {
        addError(
          lineNumber,
          headerLabel(header, cols.currency, 'Valuta'),
          `Valuta "${effectiveCurrency}" non corrisponde al conto (attesa ${targetCurrency}).`,
          'non_eur',
          cells[cols.currency],
        )
        continue
      }
    }

    const symbolColumn = [cols.amount, cols.debit, cols.credit, cols.fee].find(
      (index) => index >= 0 && foreignCurrencySymbol(cells[index], targetCurrency),
    )
    if (symbolColumn !== undefined) {
      const symbol = foreignCurrencySymbol(cells[symbolColumn], targetCurrency)
      addError(
        lineNumber,
        headerLabel(header, symbolColumn, 'Importo'),
        `Importo in "${symbol}" su un conto in ${targetCurrency}.`,
        'non_eur',
        cells[symbolColumn],
      )
      continue
    }

    // Date validation
    const rawDateCell = cells[cols.date] ?? ''
    const date = parseFormattedDate(rawDateCell, dateFormat)
    if (!date) {
      addError(
        lineNumber,
        headerLabel(header, cols.date, 'Data'),
        `Data non valida per il formato ${dateFormat}.`,
        'malformed',
        rawDateCell,
      )
      continue
    }

    // Description validation
    const label = (cells[cols.label] ?? '').trim()
    if (!label || label.length > 500) {
      addError(
        lineNumber,
        headerLabel(header, cols.label, 'Descrizione'),
        !label ? 'Descrizione mancante.' : 'Descrizione superiore a 500 caratteri.',
        'malformed',
        label.slice(0, 80),
      )
      continue
    }

    // Fee validation
    let fee = 0
    if (cols.fee >= 0 && cells[cols.fee].trim()) {
      fee = parseFormattedMoney(cells[cols.fee], numberFormat)
      if (!Number.isSafeInteger(fee) || fee < 0) {
        addError(
          lineNumber,
          headerLabel(header, cols.fee, 'Commissione'),
          `Commissione non valida per il formato ${numberFormat}.`,
          'malformed',
          cells[cols.fee],
        )
        continue
      }
    }

    // Amount / Debit / Credit validation
    let baseCents = NaN
    const rawAmount = cols.amount >= 0 ? cells[cols.amount].trim() : ''
    if (cols.amount >= 0 && (rawAmount || !hasDebitOrCredit)) {
      baseCents = parseFormattedMoney(rawAmount, numberFormat)
      if (!Number.isSafeInteger(baseCents)) {
        addError(
          lineNumber,
          headerLabel(header, cols.amount, 'Importo'),
          `Importo non valido per il formato ${numberFormat}.`,
          'malformed',
          rawAmount,
        )
        continue
      }
    } else {
      const rawDebit = cols.debit >= 0 ? cells[cols.debit].trim() : ''
      const rawCredit = cols.credit >= 0 ? cells[cols.credit].trim() : ''
      if (!rawDebit && !rawCredit) {
        const colName =
          cols.debit >= 0
            ? headerLabel(header, cols.debit, 'Addebito')
            : headerLabel(header, cols.credit, 'Accredito')
        addError(
          lineNumber,
          colName,
          'Importo mancante (Addebito e Accredito vuoti).',
          'malformed',
          '',
        )
        continue
      }
      let debitCents = 0
      let creditCents = 0
      if (rawDebit) {
        debitCents = parseFormattedMoney(rawDebit, numberFormat)
        if (!Number.isSafeInteger(debitCents)) {
          addError(
            lineNumber,
            headerLabel(header, cols.debit, 'Addebito'),
            `Addebito non valido per il formato ${numberFormat}.`,
            'malformed',
            rawDebit,
          )
          continue
        }
      }
      if (rawCredit) {
        creditCents = parseFormattedMoney(rawCredit, numberFormat)
        if (!Number.isSafeInteger(creditCents)) {
          addError(
            lineNumber,
            headerLabel(header, cols.credit, 'Accredito'),
            `Accredito non valido per il formato ${numberFormat}.`,
            'malformed',
            rawCredit,
          )
          continue
        }
      }
      baseCents = creditCents - Math.abs(debitCents)
    }

    const cents = options.expenseTracker ? -Math.abs(baseCents) : baseCents - fee
    const category = options.expenseTracker ? cells[2]?.trim() : undefined
    if (!Number.isSafeInteger(cents)) {
      addError(
        lineNumber,
        headerLabel(header, cols.amount >= 0 ? cols.amount : cols.debit, 'Importo'),
        'Importo fuori intervallo.',
        'malformed',
        rawAmount,
      )
      continue
    }

    // Preserve exact SHA-256 duplicate detection hash logic
    const typeVal = cols.type >= 0 ? (cells[cols.type] ?? '') : ''
    const extId = cols.externalId >= 0 ? (cells[cols.externalId] ?? '') : ''
    const fingerprint = JSON.stringify([rawDateCell, label, cents, category || typeVal])
    const occurrence = (occurrences.get(fingerprint) ?? 0) + 1
    occurrences.set(fingerprint, occurrence)
    const identity = extId ? ['external', extId] : ['content', fingerprint, occurrence]
    candidates.push({ cells, rawDateCell, date, label, cents, category, typeVal, extId, identity })
  }

  // Hash in parallel chunks, then keep the file order: the first copy of a row wins.
  const ids: string[] = []
  for (let start = 0; start < candidates.length; start += HASH_CHUNK_SIZE) {
    const chunk = candidates.slice(start, start + HASH_CHUNK_SIZE)
    ids.push(
      ...(await Promise.all(chunk.map((candidate) => movementId(account, candidate.identity)))),
    )
  }

  // Saved movements that cannot be an old import of another row's Memo: this file already has their
  // own row, or they have notes, which old imports never wrote.
  const notFromMemo = new Set(ids.filter((id) => existingIds.has(id)))
  for (const m of existing) if (m.notes) notFromMemo.add(m.id)

  for (const [
    index,
    { cells, rawDateCell, date, label, cents, category, typeVal, extId },
  ] of candidates.entries()) {
    const id = ids[index]
    if (known.has(id)) {
      duplicates++
      continue
    }
    const legacyLabel =
      !extId && legacyLabelColumn >= 0 && legacyLabelColumn !== cols.label
        ? (cells[legacyLabelColumn] ?? '').trim()
        : ''
    if (legacyLabel && legacyLabel.length <= 500) {
      // Counted apart, and only for rows not already recognized above.
      const legacyFingerprint = JSON.stringify([
        rawDateCell,
        legacyLabel,
        cents,
        category || typeVal,
      ])
      let legacyOccurrence = legacyOccurrences.get(legacyFingerprint) ?? 0
      let legacyId: string
      do {
        legacyOccurrence++
        legacyId = await movementId(account, ['content', legacyFingerprint, legacyOccurrence])
      } while (notFromMemo.has(legacyId))
      legacyOccurrences.set(legacyFingerprint, legacyOccurrence)
      if (existingIds.has(legacyId)) {
        duplicates++
        continue
      }
    }
    known.add(id)
    let categoryId =
      preparedRules.length > 0 ? matchPreparedPayeeRule(label, preparedRules) : undefined
    if (category && category.length <= 60) {
      const key = category.toLowerCase()
      let match = categoryByName.get(key)
      if (!match) {
        match = { id: crypto.randomUUID(), name: category }
        categoryByName.set(key, match)
        newCategories.push(match)
      }
      categoryId = match.id
    }
    const looksLikeTransfer = isTransferCsvRow(typeVal, label)
    const counterpart = looksLikeTransfer
      ? counterparts.findIndex((m) => isOppositeLeg(m, account, cents, date))
      : -1
    const kind = classifyCsvMovementKind(cents, typeVal, label, counterpart >= 0)
    if (counterpart >= 0) counterparts.splice(counterpart, 1)
    if (looksLikeTransfer && kind !== 'transfer') suggestedTransferIds.push(id)
    const rawNotes = cols.notes >= 0 ? (cells[cols.notes] ?? '').trim() : ''
    const notes = rawNotes ? rawNotes.slice(0, MAX_MOVEMENT_NOTES_LENGTH).trim() : undefined
    const movement: Movement = {
      id,
      account,
      date,
      label,
      cents,
      kind,
      ...(categoryId ? { categoryId } : {}),
      ...(notes ? { notes } : {}),
    }
    movements.push(movement)
  }

  movements.sort((a, b) => a.date.localeCompare(b.date))
  const netCents = movements.reduce((sum, m) => sum + m.cents, 0)
  const transferCount = movements.reduce((count, m) => count + (m.kind === 'transfer' ? 1 : 0), 0)
  const dateRange =
    movements.length > 0
      ? { from: movements[0].date, to: movements[movements.length - 1].date }
      : null

  return {
    movements,
    ...(newCategories.length > 0 ? { newCategories } : {}),
    errors,
    nonEurCount,
    malformedCount,
    skipped,
    duplicates,
    transferCount,
    suggestedTransferIds,
    rows: dataRows.length,
    netCents,
    dateRange,
  }
}

export function applyImportBatch(
  ledger: Ledger,
  params: {
    account: string
    fileName: string
    movements: Movement[]
    profile: SavedImportProfile
    newCategories?: Category[]
    saveMapping?: boolean
    batchId?: string
    importedAt?: string
  },
): Ledger {
  const batchId = params.batchId ?? crypto.randomUUID()
  const importedAt = params.importedAt ?? new Date().toISOString()
  const referenced = new Set(params.movements.map((m) => m.categoryId))
  const categories = [...(ledger.categories ?? [])]
  const byName = new Map(
    categories.map((category) => [category.name.trim().toLowerCase(), category.id]),
  )
  const categoryIds = new Map<string, string>()
  for (const category of params.newCategories ?? []) {
    if (!referenced.has(category.id)) continue
    const name = category.name.trim().toLowerCase()
    const existing = byName.get(name)
    if (existing) {
      categoryIds.set(category.id, existing)
    } else {
      byName.set(name, category.id)
      categories.push(category)
    }
  }

  const taggedMovements = params.movements.map((m) => ({
    ...m,
    ...(m.categoryId && categoryIds.has(m.categoryId)
      ? { categoryId: categoryIds.get(m.categoryId) }
      : {}),
    importBatchId: batchId,
  }))
  const netCents = taggedMovements.reduce((sum, m) => sum + m.cents, 0)
  const batch: ImportBatch = {
    id: batchId,
    importedAt,
    account: params.account,
    fileName: params.fileName,
    rowCount: taggedMovements.length,
    netCents,
  }
  return {
    ...ledger,
    movements: [...ledger.movements, ...taggedMovements],
    ...(categories.length > (ledger.categories?.length ?? 0) ? { categories } : {}),
    ...(params.saveMapping !== false
      ? {
          importMappings: { ...(ledger.importMappings ?? {}), [params.account]: params.profile },
        }
      : {}),
    importBatches: [batch, ...(ledger.importBatches ?? [])],
  }
}

export function describeImportRollbacks(ledger: Ledger) {
  const movementsByBatch = new Map<string, Movement[]>()
  for (const movement of ledger.movements) {
    if (!movement.importBatchId) continue
    const group = movementsByBatch.get(movement.importBatchId) ?? []
    group.push(movement)
    movementsByBatch.set(movement.importBatchId, group)
  }
  return new Map(
    (ledger.importBatches ?? []).map((batch) => {
      const movements = movementsByBatch.get(batch.id) ?? []
      const centsByAccount = new Map<string, number>()
      for (const movement of movements) {
        centsByAccount.set(
          movement.account,
          (centsByAccount.get(movement.account) ?? 0) - movement.cents,
        )
      }
      const key = JSON.stringify([
        batch.id,
        batch.fileName,
        batch.account,
        batch.importedAt,
        movements.map(({ id, account, date, label, cents }) => [id, account, date, label, cents]),
      ])
      return [batch.id, { key, count: movements.length, centsByAccount }] as const
    }),
  )
}

export function confirmImportRollback(
  ledger: Ledger,
  batchId: string,
  expectedKey: string,
): Ledger {
  if (describeImportRollbacks(ledger).get(batchId)?.key !== expectedKey) {
    throw new Error(
      'I movimenti dell’importazione sono cambiati. Rivedi il riepilogo prima di confermare.',
    )
  }
  return rollbackImportBatch(ledger, batchId)
}

export function rollbackImportBatch(ledger: Ledger, batchId: string): Ledger {
  return {
    ...ledger,
    movements: ledger.movements.filter((m) => m.importBatchId !== batchId),
    importBatches: (ledger.importBatches ?? []).filter((b) => b.id !== batchId),
  }
}
