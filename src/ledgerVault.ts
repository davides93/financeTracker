import {
  clearStorage,
  readRevision,
  readStorage,
  StorageError,
  writeStorage,
} from './vaultStorage.ts'
import type { StorageRevision } from './vaultStorage.ts'
import { MAX_BACKUP_BYTES, MIN_PASSPHRASE_LENGTH } from './vaultGateState.ts'
import { normalizeSavedValuation } from './revolutPricing.ts'
import type { SavedValuation } from './revolutPricing.ts'
import type { RevolutSnapshot } from './RevolutInvestments'
import type { Report } from './portfolioReport'
import type { ManualPortfolioAccount } from './manualPortfolio'
export type CsvDelimiter = ',' | ';' | '\t'
export type CsvDateFormat = 'YYYY-MM-DD' | 'DD/MM/YYYY' | 'MM/DD/YYYY'
export type CsvNumberFormat = '1.234,56' | '1,234.56'
export type CsvColumnMapping = {
  date: string
  label: string
  amount?: string
  debit?: string
  credit?: string
  currency?: string
  fee?: string
  state?: string
  type?: string
  externalId?: string
  notes?: string
}
export type SavedImportProfile = {
  delimiter: CsvDelimiter
  headerRow: number
  dateFormat: CsvDateFormat
  numberFormat: CsvNumberFormat
  defaultCurrency: string
  skipInvalidRows: boolean
  columns: CsvColumnMapping
}
export type ImportBatch = {
  id: string
  importedAt: string
  account: string
  fileName: string
  rowCount: number
  netCents: number
}
export type CategoryColorToken =
  'forest' | 'sage' | 'amber' | 'terracotta' | 'slate' | 'plum' | 'teal' | 'ochre'
export type Category = {
  id: string
  name: string
  color?: CategoryColorToken
}
export type PayeeRule = {
  id: string
  keyword: string
  categoryId: string
}
export type CategoryBudget = {
  categoryId: string
  monthlyLimitCents: number
  rollover: boolean
  startMonth?: string
}
export type RecurringFrequency =
  'weekly' | 'biweekly' | 'monthly' | 'monthly-last' | 'quarterly' | 'yearly'
export type WeekendShift = 'none' | 'previous' | 'next'
export type RecurringScheduleBase = {
  id: string
  label: string
  cents: number
  frequency: RecurringFrequency
  dayOfMonth?: number
  weekendShift: WeekendShift
  nextDueDate: string
  baseDueDate?: string
  paused?: boolean
  lastPostedCycleDate?: string
}
export type PersonalRecurringSchedule = RecurringScheduleBase & {
  scope: 'personal'
  kind: 'income' | 'expense' | 'transfer'
  account: string
  targetAccount?: string
  categoryId?: string
}
export type SharedRecurringSchedule = RecurringScheduleBase & {
  scope: 'shared'
  spaceId: string
  payer: string // Participant id; 'other' in two-person spaces.
}
export type RecurringSchedule = PersonalRecurringSchedule | SharedRecurringSchedule
export type AccountClassification = 'asset' | 'liability'
export type AccountSubtype = 'checking' | 'savings' | 'credit_card' | 'loan' | 'other'
export type FxRateToEur = {
  rate: number
  updatedAt: string
}
export type Account = {
  id: string
  name: string
  provider: string
  opening: number
  currency?: string
  lastReconciledAt?: string
  lastReconciledBalanceCents?: number
  classification?: AccountClassification
  subtype?: AccountSubtype
}
export type Movement = {
  id: string
  account: string
  date: string
  label: string
  cents: number
  kind: 'income' | 'expense' | 'transfer' | 'adjustment'
  personalExpenseCents?: number // Personal share when it differs from the bank movement.
  categoryId?: string
  notes?: string
  transferGroup?: string
  importBatchId?: string
  scheduleId?: string
  scheduleCycleDate?: string
}
export type SpaceParticipant = {
  id: string
  name: string
  isLocal?: boolean
}
export type SplitMode = 'equal' | 'exact' | 'percentage'
export type ExpenseShare = {
  participantId: string
  cents: number
  percentageBps?: number
}
export type SharedExpense = {
  id: string
  date?: string
  label: string
  cents: number
  payer: string
  splitMode?: SplitMode
  splits?: ExpenseShare[]
  linkedMovementId?: string
  linkedAccountId?: string
  scheduleId?: string
  scheduleCycleDate?: string
}
export type SpaceSettlement = {
  id: string
  date: string
  fromParticipantId: string
  toParticipantId: string
  cents: number
  note?: string
  voidedAt?: string
  linkedMovementId?: string
  linkedAccountId?: string
}
export type Space = {
  id: string
  name: string
  member?: string
  participants?: SpaceParticipant[]
  expenses: SharedExpense[]
  settlements?: SpaceSettlement[]
}
export type ForecastCapitalBase = 'cash' | 'net-worth'
export type ForecastSettings = {
  capitalBase: ForecastCapitalBase
  monthlySavingsCents?: number
  annualReturnPct: number
  horizonYears: number
  inflationPct: number
  showPurchasingPower?: boolean
}
export type SavingsGoal = {
  id: string
  title: string
  targetCents: number
  targetDate: string
  monthlyTargetCents?: number
}
export type Ledger = {
  accounts: Account[]
  movements: Movement[]
  spaces: Space[]
  portfolio?: Report
  manualPortfolio?: ManualPortfolioAccount[]
  revolutInvestments?: RevolutSnapshot
  revolutValuation?: SavedValuation
  importMappings?: Record<string, SavedImportProfile>
  importBatches?: ImportBatch[]
  categories?: Category[]
  payeeRules?: PayeeRule[]
  budgets?: CategoryBudget[]
  recurringSchedules?: RecurringSchedule[]
  fxRatesToEur?: Record<string, FxRateToEur>
  goals?: SavingsGoal[]
  forecastSettings?: ForecastSettings
}

export type VaultErrorCode =
  | 'wrong-passphrase'
  | 'passphrase-too-short'
  | 'passphrase-mismatch'
  | 'invalid-json'
  | 'backup-too-large'
  | 'invalid-schema'
  | 'backup-conflict'
  | 'concurrent-modification'
  | 'storage-failure'

export class VaultError extends Error {
  readonly code: VaultErrorCode
  constructor(code: VaultErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'VaultError'
    this.code = code
  }
}

export { MAX_BACKUP_BYTES, MIN_PASSPHRASE_LENGTH }

export type UnlockOptions = { replace?: boolean; overwrite?: boolean }

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const ENCODE_CHUNK_BYTES = 12_288 // Multiple of 3 bytes so intermediate btoa chunks emit no '=' padding.
const DECODE_CHUNK_CHARS = 16_384 // Multiple of 4 base64 characters.
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/

type DecodedEnvelope = {
  salt: Uint8Array<ArrayBuffer>
  iv: Uint8Array<ArrayBuffer>
  data: Uint8Array<ArrayBuffer>
}

function invalidEnvelopeError(fromBackup: boolean, cause?: unknown): VaultError {
  return new VaultError(
    'invalid-json',
    fromBackup
      ? 'Il file selezionato non è una copia cifrata valida di Orizzonte. Scegli un altro file .json.'
      : 'Il formato cifrato dell’archivio locale è danneggiato. Ripristina una copia cifrata o azzera l’archivio da «Recupero archivio».',
    cause !== undefined ? { cause } : undefined,
  )
}

function encodeBase64(bytes: Uint8Array): string {
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += ENCODE_CHUNK_BYTES) {
    const chunk = bytes.subarray(offset, offset + ENCODE_CHUNK_BYTES)
    chunks.push(btoa(String.fromCharCode.apply(null, chunk as unknown as number[])))
  }
  return chunks.join('')
}

function decodeBase64(value: unknown, fromBackup: boolean): Uint8Array<ArrayBuffer> {
  if (typeof value !== 'string' || value.length % 4 !== 0 || !BASE64_PATTERN.test(value)) {
    throw invalidEnvelopeError(fromBackup)
  }
  if (value.length === 0) return new Uint8Array(0)
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0
  const output = new Uint8Array((value.length / 4) * 3 - padding)
  let outOffset = 0
  for (let offset = 0; offset < value.length; offset += DECODE_CHUNK_CHARS) {
    const binary = atob(value.slice(offset, offset + DECODE_CHUNK_CHARS))
    for (let i = 0; i < binary.length; i++) output[outOffset++] = binary.charCodeAt(i)
  }
  return output
}

function decodeByteArray(value: unknown, fromBackup: boolean): Uint8Array<ArrayBuffer> {
  if (!Array.isArray(value)) throw invalidEnvelopeError(fromBackup)
  const bytes = new Uint8Array(value.length)
  for (let i = 0; i < value.length; i++) {
    const n = value[i]
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 255) {
      throw invalidEnvelopeError(fromBackup)
    }
    bytes[i] = n
  }
  return bytes
}

export const emptyLedger: Ledger = { accounts: [], movements: [], spaces: [] }
export const hasVault = () => readStorage() !== null
export const encryptedBackup = () => readStorage()

function parseEnvelope(source: string, fromBackup: boolean): DecodedEnvelope {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch (cause) {
    throw new VaultError(
      'invalid-json',
      fromBackup
        ? 'Il file di backup non è un JSON valido. Seleziona una copia cifrata esportata da Orizzonte.'
        : 'I dati salvati nell’archivio locale non sono leggibili. Ripristina una copia cifrata o azzera l’archivio da «Recupero archivio».',
      { cause },
    )
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw invalidEnvelopeError(fromBackup)
  }
  const record = parsed as Record<string, unknown>
  let envelope: DecodedEnvelope
  if ('v' in record && record.v !== undefined) {
    if (record.v !== 2) throw invalidEnvelopeError(fromBackup)
    envelope = {
      salt: decodeBase64(record.salt, fromBackup),
      iv: decodeBase64(record.iv, fromBackup),
      data: decodeBase64(record.data, fromBackup),
    }
  } else {
    envelope = {
      salt: decodeByteArray(record.salt, fromBackup),
      iv: decodeByteArray(record.iv, fromBackup),
      data: decodeByteArray(record.data, fromBackup),
    }
  }
  if (
    envelope.salt.byteLength !== 16 ||
    envelope.iv.byteLength !== 12 ||
    envelope.data.byteLength < 16
  ) {
    throw invalidEnvelopeError(fromBackup)
  }
  return envelope
}

function parseLedger(plaintext: string): Ledger {
  let parsed: unknown
  try {
    parsed = JSON.parse(plaintext)
  } catch (cause) {
    throw new VaultError(
      'invalid-schema',
      'Il contenuto decifrato dell’archivio non è valido. Verifica il file di backup o azzera l’archivio locale.',
      { cause },
    )
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !Array.isArray((parsed as Ledger).accounts) ||
    !Array.isArray((parsed as Ledger).movements) ||
    !Array.isArray((parsed as Ledger).spaces) ||
    ((parsed as Ledger).recurringSchedules !== undefined &&
      !Array.isArray((parsed as Ledger).recurringSchedules)) ||
    ((parsed as Ledger).fxRatesToEur !== undefined &&
      (typeof (parsed as Ledger).fxRatesToEur !== 'object' ||
        (parsed as Ledger).fxRatesToEur === null ||
        Array.isArray((parsed as Ledger).fxRatesToEur))) ||
    ((parsed as Ledger).goals !== undefined && !Array.isArray((parsed as Ledger).goals)) ||
    ((parsed as Ledger).forecastSettings !== undefined &&
      (typeof (parsed as Ledger).forecastSettings !== 'object' ||
        (parsed as Ledger).forecastSettings === null ||
        Array.isArray((parsed as Ledger).forecastSettings)))
  ) {
    throw new VaultError(
      'invalid-schema',
      'La struttura dell’archivio non è valida. Seleziona una copia cifrata compatibile con Orizzonte.',
    )
  }
  const ledger = parsed as Ledger
  if (ledger.revolutValuation && typeof ledger.revolutValuation === 'object') {
    ledger.revolutValuation = normalizeSavedValuation(ledger.revolutValuation)
  }
  return ledger
}

function encodeLedger(ledger: Ledger) {
  const payload: Ledger =
    ledger.revolutValuation && typeof ledger.revolutValuation === 'object'
      ? { ...ledger, revolutValuation: normalizeSavedValuation(ledger.revolutValuation) }
      : ledger
  return encoder.encode(JSON.stringify(payload))
}

async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, [
    'deriveKey',
  ])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600_000, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

async function decryptEnvelope(
  envelope: DecodedEnvelope,
  key: CryptoKey,
  wrongPassphraseMessage: string,
): Promise<Ledger> {
  let decrypted: ArrayBuffer
  try {
    decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: envelope.iv },
      key,
      envelope.data,
    )
  } catch (cause) {
    throw new VaultError('wrong-passphrase', wrongPassphraseMessage, { cause })
  }
  return parseLedger(decoder.decode(decrypted))
}

function toStorageError(cause: unknown, fallback: string): VaultError {
  if (cause instanceof VaultError) return cause
  if (cause instanceof StorageError) {
    return new VaultError(cause.kind, cause.message, { cause })
  }
  if (cause instanceof Error && cause.message.startsWith('Archivio modificato')) {
    return new VaultError('concurrent-modification', cause.message, { cause })
  }
  return new VaultError('storage-failure', fallback, { cause })
}

export async function resetVault() {
  let expected: StorageRevision
  try {
    expected = readRevision()
  } catch (cause) {
    throw toStorageError(
      cause,
      'Impossibile accedere allo spazio locale del dispositivo. Ricarica la pagina e riprova.',
    )
  }
  try {
    await clearStorage(expected)
  } catch (cause) {
    throw toStorageError(
      cause,
      'Impossibile azzerare l’archivio locale. Verifica i permessi di archiviazione e riprova.',
    )
  }
}

export async function unlockVault(password: string, backup?: string, options?: UnlockOptions) {
  let raw: string | null
  let revision: StorageRevision
  try {
    raw = readStorage()
    revision = readRevision()
  } catch (cause) {
    throw toStorageError(
      cause,
      'Impossibile leggere lo spazio locale del dispositivo. Ricarica la pagina e riprova.',
    )
  }
  const fromBackup = backup !== undefined
  const allowReplace = Boolean(options?.replace || options?.overwrite)
  if (fromBackup && raw !== null && !allowReplace) {
    throw new VaultError(
      'backup-conflict',
      'Esiste già un archivio locale. Apri «Recupero archivio» e conferma la sostituzione per ripristinare questa copia.',
    )
  }
  if (fromBackup && encoder.encode(backup).byteLength > MAX_BACKUP_BYTES) {
    throw new VaultError('backup-too-large', 'Il file di backup supera il limite di 50 MB.')
  }
  const source = fromBackup ? backup : raw
  if (!source && password.length < MIN_PASSPHRASE_LENGTH) {
    throw new VaultError(
      'passphrase-too-short',
      `La passphrase deve contenere almeno ${MIN_PASSPHRASE_LENGTH} caratteri.`,
    )
  }
  if (!password) {
    throw new VaultError('wrong-passphrase', 'Inserisci la passphrase per sbloccare l’archivio.')
  }

  const stored = source !== null ? parseEnvelope(source, fromBackup) : undefined
  let salt = stored ? stored.salt : crypto.getRandomValues(new Uint8Array(16))
  let saltBase64 = encodeBase64(salt)
  let key = await deriveKey(password, salt)
  const ledger = stored
    ? await decryptEnvelope(
        stored,
        key,
        fromBackup
          ? 'Passphrase errata per questa copia cifrata. Verifica la passphrase e riprova.'
          : 'Passphrase errata. Controlla eventuali maiuscole o usa «Recupero archivio» per ripristinare una copia o azzerare i dati locali.',
      )
    : emptyLedger

  let currentLedger = ledger

  // Writes of this session wait for each other. Otherwise the later one finds a stored value it does
  // not expect and blames another tab for a change made here.
  let lastWrite: Promise<unknown> = Promise.resolve()
  function inTurn<T>(write: () => Promise<T>): Promise<T> {
    const result = lastWrite.then(write)
    lastWrite = result.catch(() => {})
    return result
  }

  function save(next: Ledger, previous: Ledger = currentLedger) {
    return inTurn(() => writeLedger(next, previous))
  }

  function changePassphrase(
    currentPassword: string,
    nextPassword: string,
    confirmNextPassword?: string,
  ) {
    return inTurn(() => rotatePassphrase(currentPassword, nextPassword, confirmNextPassword))
  }

  async function writeLedger(next: Ledger, previous: Ledger) {
    if (previous !== currentLedger) {
      throw new VaultError(
        'concurrent-modification',
        'Archivio aggiornato durante l’operazione. Riprova.',
      )
    }
    const expected = revision
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encodeLedger(next))
    const serialized = JSON.stringify({
      v: 2,
      salt: saltBase64,
      iv: encodeBase64(iv),
      data: encodeBase64(new Uint8Array(data)),
    })
    try {
      revision = await writeStorage(expected, serialized)
    } catch (cause) {
      throw toStorageError(
        cause,
        'Impossibile salvare l’archivio nello spazio locale. Verifica lo spazio disponibile o le impostazioni di privacy del browser e riprova.',
      )
    }
    currentLedger = next
  }

  async function rotatePassphrase(
    currentPassword: string,
    nextPassword: string,
    confirmNextPassword?: string,
  ) {
    if (!currentPassword) {
      throw new VaultError('wrong-passphrase', 'Inserisci la passphrase attuale.')
    }
    if (nextPassword.length < MIN_PASSPHRASE_LENGTH) {
      throw new VaultError(
        'passphrase-too-short',
        `La nuova passphrase deve contenere almeno ${MIN_PASSPHRASE_LENGTH} caratteri.`,
      )
    }
    if (confirmNextPassword !== undefined && nextPassword !== confirmNextPassword) {
      throw new VaultError(
        'passphrase-mismatch',
        'La nuova passphrase e la conferma non coincidono.',
      )
    }
    const expected = revision
    let currentRaw: string | null
    let currentRevision: StorageRevision
    try {
      currentRaw = readStorage()
      currentRevision = readRevision()
    } catch (cause) {
      throw toStorageError(
        cause,
        'Impossibile accedere allo spazio locale del dispositivo. Riprova.',
      )
    }
    if (currentRaw === null || currentRevision !== expected) {
      throw new VaultError(
        'concurrent-modification',
        'Archivio modificato in un’altra scheda. Blocca e riapri.',
      )
    }
    const currentEnvelope = parseEnvelope(currentRaw, false)
    const verifyKey = await deriveKey(currentPassword, currentEnvelope.salt)
    await decryptEnvelope(currentEnvelope, verifyKey, 'Passphrase attuale non corretta.')

    const nextSalt = crypto.getRandomValues(new Uint8Array(16))
    const nextSaltBase64 = encodeBase64(nextSalt)
    const nextIv = crypto.getRandomValues(new Uint8Array(12))
    const nextKey = await deriveKey(nextPassword, nextSalt)
    const data = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nextIv },
      nextKey,
      encodeLedger(currentLedger),
    )
    let latestRevision: StorageRevision
    try {
      latestRevision = readRevision()
    } catch (cause) {
      throw toStorageError(
        cause,
        'Impossibile accedere allo spazio locale del dispositivo. Riprova.',
      )
    }
    if (latestRevision !== expected) {
      throw new VaultError(
        'concurrent-modification',
        'Archivio modificato in un’altra scheda. Blocca e riapri.',
      )
    }
    const serialized = JSON.stringify({
      v: 2,
      salt: nextSaltBase64,
      iv: encodeBase64(nextIv),
      data: encodeBase64(new Uint8Array(data)),
    })
    try {
      revision = await writeStorage(expected, serialized)
    } catch (cause) {
      throw toStorageError(
        cause,
        'Impossibile salvare l’archivio ricifrato nello spazio locale. Riprova.',
      )
    }
    salt = nextSalt
    saltBase64 = nextSaltBase64
    key = nextKey
  }

  if (!stored || fromBackup) await save(ledger)
  return { ledger, save, changePassphrase }
}
