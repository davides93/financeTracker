import { clearStorage, readStorage, StorageError, writeStorage } from './vaultStorage.ts'
import type { SavedValuation } from './RevolutValuation'
import type { RevolutSnapshot } from './RevolutInvestments'
import type { Report } from './portfolioReport'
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
}
export type SavedImportProfile = {
  delimiter: CsvDelimiter
  headerRow: number
  dateFormat: CsvDateFormat
  numberFormat: CsvNumberFormat
  defaultCurrency: 'EUR' | ''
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
export type Account = { id: string; name: string; provider: string; opening: number }
export type Movement = { id: string; account: string; date: string; label: string; cents: number; kind: 'income' | 'expense' | 'transfer'; importBatchId?: string }
export type SharedExpense = { id: string; label: string; cents: number; payer: 'me' | 'other' }
export type Space = { id: string; name: string; member: string; expenses: SharedExpense[] }
export type Ledger = {
  accounts: Account[]
  movements: Movement[]
  spaces: Space[]
  portfolio?: Report
  revolutInvestments?: RevolutSnapshot
  revolutValuation?: SavedValuation
  importMappings?: Record<string, SavedImportProfile>
  importBatches?: ImportBatch[]
}

export type VaultErrorCode =
  | 'PASSPHRASE_TOO_SHORT'
  | 'PASSPHRASE_MISMATCH'
  | 'WRONG_PASSPHRASE'
  | 'MALFORMED_BACKUP'
  | 'BACKUP_TOO_LARGE'
  | 'INVALID_SCHEMA'
  | 'CONCURRENT_MODIFICATION'
  | 'STORAGE_WRITE_ERROR'
  | 'VAULT_EXISTS'

export class VaultError extends Error {
  readonly code: VaultErrorCode
  constructor(code: VaultErrorCode, message: string) {
    super(message)
    this.name = 'VaultError'
    this.code = code
  }
}

export const MIN_PASSPHRASE_LENGTH = 12
export const MAX_BACKUP_BYTES = 10_000_000

export type UnlockOptions = { overwrite?: boolean }

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const ENCODE_CHUNK_BYTES = 12_288 // Multiple of 3 bytes so intermediate btoa chunks emit no '=' padding.
const DECODE_CHUNK_CHARS = 16_384 // Multiple of 4 base64 characters.
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/

type DecodedEnvelope = { salt: Uint8Array<ArrayBuffer>; iv: Uint8Array<ArrayBuffer>; data: Uint8Array<ArrayBuffer> }

function encodeBase64(bytes: Uint8Array): string {
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += ENCODE_CHUNK_BYTES) {
    const chunk = bytes.subarray(offset, offset + ENCODE_CHUNK_BYTES)
    chunks.push(btoa(String.fromCharCode.apply(null, chunk as unknown as number[])))
  }
  return chunks.join('')
}

function decodeBase64(value: unknown, errorMessage: string): Uint8Array<ArrayBuffer> {
  if (typeof value !== 'string' || value.length % 4 !== 0 || !BASE64_PATTERN.test(value)) {
    throw new VaultError('MALFORMED_BACKUP', errorMessage)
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

function decodeByteArray(value: unknown, errorMessage: string): Uint8Array<ArrayBuffer> {
  if (!Array.isArray(value)) throw new VaultError('MALFORMED_BACKUP', errorMessage)
  const bytes = new Uint8Array(value.length)
  for (let i = 0; i < value.length; i++) {
    const n = value[i]
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 255) {
      throw new VaultError('MALFORMED_BACKUP', errorMessage)
    }
    bytes[i] = n
  }
  return bytes
}

export const emptyLedger: Ledger = { accounts: [], movements: [], spaces: [] }
export const hasVault = () => readStorage() !== null
export const encryptedBackup = () => readStorage()

function parseEnvelope(source: string, isBackup: boolean): DecodedEnvelope {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    throw new VaultError(
      'MALFORMED_BACKUP',
      isBackup ? 'Il file di backup non è un JSON valido.' : 'L’archivio locale non è in un formato JSON valido.',
    )
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new VaultError(
      'MALFORMED_BACKUP',
      isBackup ? 'Il file di backup non contiene un archivio cifrato valido.' : 'Struttura cifrata dell’archivio locale non valida.',
    )
  }
  const formatError = isBackup
    ? 'Il file di backup non ha il formato cifrato atteso (salt, iv, data).'
    : 'L’archivio locale è danneggiato o incompleto.'
  const record = parsed as Record<string, unknown>
  let envelope: DecodedEnvelope
  if ('v' in record && record.v !== undefined) {
    if (record.v !== 2) throw new VaultError('MALFORMED_BACKUP', formatError)
    envelope = {
      salt: decodeBase64(record.salt, formatError),
      iv: decodeBase64(record.iv, formatError),
      data: decodeBase64(record.data, formatError),
    }
  } else {
    envelope = {
      salt: decodeByteArray(record.salt, formatError),
      iv: decodeByteArray(record.iv, formatError),
      data: decodeByteArray(record.data, formatError),
    }
  }
  if (envelope.salt.byteLength !== 16 || envelope.iv.byteLength !== 12 || envelope.data.byteLength < 16) {
    throw new VaultError('MALFORMED_BACKUP', formatError)
  }
  return envelope
}

function validateLedger(value: unknown): Ledger {
  if (!value || typeof value !== 'object') {
    throw new VaultError('INVALID_SCHEMA', 'Struttura dell’archivio non valida o non supportata.')
  }
  const candidate = value as Partial<Ledger>
  if (!Array.isArray(candidate.accounts) || !Array.isArray(candidate.movements) || !Array.isArray(candidate.spaces)) {
    throw new VaultError('INVALID_SCHEMA', 'Struttura dell’archivio non valida o non supportata.')
  }
  return candidate as Ledger
}

async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600_000, hash: 'SHA-256' },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  )
}

async function decryptEnvelope(envelope: DecodedEnvelope, key: CryptoKey, wrongPassphraseMessage: string): Promise<Ledger> {
  let decrypted: ArrayBuffer
  try {
    decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: envelope.iv },
      key,
      envelope.data,
    )
  } catch {
    throw new VaultError('WRONG_PASSPHRASE', wrongPassphraseMessage)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(decoder.decode(decrypted))
  } catch {
    throw new VaultError('INVALID_SCHEMA', 'Contenuto dell’archivio non leggibile o danneggiato.')
  }
  return validateLedger(parsed)
}

function mapStorageError(err: unknown): VaultError {
  if (err instanceof VaultError) return err
  if (err instanceof StorageError) {
    return new VaultError(err.kind, err.message)
  }
  return new VaultError('STORAGE_WRITE_ERROR', 'Impossibile salvare l’archivio: spazio del browser esaurito o archiviazione non disponibile.')
}

export async function resetVault() {
  const expected = readStorage()
  try {
    await clearStorage(expected)
  } catch (err) {
    throw mapStorageError(err)
  }
}

export async function unlockVault(password: string, backup?: string, options?: UnlockOptions) {
  const raw = readStorage()
  const isBackup = backup !== undefined
  if (isBackup && raw !== null && !options?.overwrite) {
    throw new VaultError('VAULT_EXISTS', 'Esiste già un archivio locale. Usa la sezione di recupero con conferma per sostituirlo.')
  }
  if (isBackup && encoder.encode(backup).byteLength > MAX_BACKUP_BYTES) {
    throw new VaultError('BACKUP_TOO_LARGE', 'Il file di backup supera il limite di 10 MB.')
  }
  const source = isBackup ? backup : raw
  if (!source && password.length < MIN_PASSPHRASE_LENGTH) {
    throw new VaultError('PASSPHRASE_TOO_SHORT', `La passphrase deve contenere almeno ${MIN_PASSPHRASE_LENGTH} caratteri.`)
  }
  if (!password) {
    throw new VaultError('WRONG_PASSPHRASE', 'Inserisci la passphrase per sbloccare l’archivio.')
  }

  const stored = source !== null ? parseEnvelope(source, isBackup) : undefined
  let salt = stored ? stored.salt : crypto.getRandomValues(new Uint8Array(16))
  let saltBase64 = encodeBase64(salt)
  let key = await deriveKey(password, salt)
  const ledger = stored
    ? await decryptEnvelope(stored, key, isBackup ? 'Passphrase errata per questo file di backup.' : 'Passphrase errata. Riprova.')
    : emptyLedger

  let revision = raw
  let currentLedger = ledger

  async function save(next: Ledger, previous: Ledger = currentLedger) {
    if (previous !== currentLedger) {
      throw new VaultError('CONCURRENT_MODIFICATION', 'Archivio aggiornato durante l’operazione. Riprova.')
    }
    const expected = revision
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(JSON.stringify(next)))
    if (readStorage() !== expected) {
      throw new VaultError('CONCURRENT_MODIFICATION', 'Archivio modificato in un’altra scheda. Blocca e riapri.')
    }
    const serialized = JSON.stringify({ v: 2, salt: saltBase64, iv: encodeBase64(iv), data: encodeBase64(new Uint8Array(data)) })
    try {
      await writeStorage(expected, serialized)
    } catch (err) {
      throw mapStorageError(err)
    }
    revision = serialized
    currentLedger = next
  }

  async function changePassphrase(currentPassword: string, nextPassword: string, confirmNextPassword?: string) {
    if (!currentPassword) {
      throw new VaultError('WRONG_PASSPHRASE', 'Inserisci la passphrase attuale.')
    }
    if (nextPassword.length < MIN_PASSPHRASE_LENGTH) {
      throw new VaultError('PASSPHRASE_TOO_SHORT', `La nuova passphrase deve contenere almeno ${MIN_PASSPHRASE_LENGTH} caratteri.`)
    }
    if (confirmNextPassword !== undefined && nextPassword !== confirmNextPassword) {
      throw new VaultError('PASSPHRASE_MISMATCH', 'La nuova passphrase e la conferma non coincidono.')
    }
    const expected = revision
    const currentRaw = readStorage()
    if (expected === null || currentRaw !== expected) {
      throw new VaultError('CONCURRENT_MODIFICATION', 'Archivio modificato in un’altra scheda. Blocca e riapri.')
    }
    const currentEnvelope = parseEnvelope(expected, false)
    const verifyKey = await deriveKey(currentPassword, currentEnvelope.salt)
    await decryptEnvelope(currentEnvelope, verifyKey, 'Passphrase attuale non corretta.')

    const nextSalt = crypto.getRandomValues(new Uint8Array(16))
    const nextSaltBase64 = encodeBase64(nextSalt)
    const nextIv = crypto.getRandomValues(new Uint8Array(12))
    const nextKey = await deriveKey(nextPassword, nextSalt)
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nextIv }, nextKey, encoder.encode(JSON.stringify(currentLedger)))
    if (readStorage() !== expected) {
      throw new VaultError('CONCURRENT_MODIFICATION', 'Archivio modificato in un’altra scheda. Blocca e riapri.')
    }
    const serialized = JSON.stringify({ v: 2, salt: nextSaltBase64, iv: encodeBase64(nextIv), data: encodeBase64(new Uint8Array(data)) })
    try {
      await writeStorage(expected, serialized)
    } catch (err) {
      throw mapStorageError(err)
    }
    salt = nextSalt
    saltBase64 = nextSaltBase64
    key = nextKey
    revision = serialized
  }

  if (!stored || isBackup) await save(ledger)
  return { ledger, save, changePassphrase }
}
