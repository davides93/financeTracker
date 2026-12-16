import { clearStorage, readStorage, StorageError, writeStorage } from './vaultStorage.ts'
import type { SavedValuation } from './RevolutValuation'
import type { RevolutSnapshot } from './RevolutInvestments'
import type { Report } from './portfolioReport'
export type Account = { id: string; name: string; provider: string; opening: number }
export type Movement = { id: string; account: string; date: string; label: string; cents: number; kind: 'income' | 'expense' | 'transfer' }
export type SharedExpense = { id: string; label: string; cents: number; payer: 'me' | 'other' }
export type Space = { id: string; name: string; member: string; expenses: SharedExpense[] }
export type Ledger = { accounts: Account[]; movements: Movement[]; spaces: Space[]; portfolio?: Report; revolutInvestments?: RevolutSnapshot; revolutValuation?: SavedValuation }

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

type VaultEnvelope = { salt: number[]; iv: number[]; data: number[] }
export type UnlockOptions = { overwrite?: boolean }

const encoder = new TextEncoder()
const decoder = new TextDecoder()
export const emptyLedger: Ledger = { accounts: [], movements: [], spaces: [] }
export const hasVault = () => readStorage() !== null
export const encryptedBackup = () => readStorage()

function isByteArray(value: unknown, exactLength?: number): value is number[] {
  if (!Array.isArray(value)) return false
  if (exactLength !== undefined ? value.length !== exactLength : value.length === 0) return false
  return value.every(n => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 255)
}

function parseEnvelope(source: string, isBackup: boolean): VaultEnvelope {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    throw new VaultError(
      'MALFORMED_BACKUP',
      isBackup ? 'Il file di backup non è un JSON valido.' : 'L’archivio locale non è in un formato JSON valido.',
    )
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new VaultError(
      'MALFORMED_BACKUP',
      isBackup ? 'Il file di backup non contiene un archivio cifrato valido.' : 'Struttura cifrata dell’archivio locale non valida.',
    )
  }
  const candidate = parsed as Record<string, unknown>
  if (!isByteArray(candidate.salt, 16) || !isByteArray(candidate.iv, 12) || !isByteArray(candidate.data)) {
    throw new VaultError(
      'MALFORMED_BACKUP',
      isBackup ? 'Il file di backup non ha il formato cifrato atteso (salt, iv, data).' : 'L’archivio locale è danneggiato o incompleto.',
    )
  }
  return { salt: candidate.salt, iv: candidate.iv, data: candidate.data }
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

async function decryptEnvelope(envelope: VaultEnvelope, key: CryptoKey, wrongPassphraseMessage: string): Promise<Ledger> {
  let decrypted: ArrayBuffer
  try {
    decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: Uint8Array.from(envelope.iv) },
      key,
      Uint8Array.from(envelope.data),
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
  let salt = stored ? Uint8Array.from(stored.salt) : crypto.getRandomValues(new Uint8Array(16))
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
    const serialized = JSON.stringify({ salt: [...salt], iv: [...iv], data: [...new Uint8Array(data)] })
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
    const verifyKey = await deriveKey(currentPassword, Uint8Array.from(currentEnvelope.salt))
    await decryptEnvelope(currentEnvelope, verifyKey, 'Passphrase attuale non corretta.')

    const nextSalt = crypto.getRandomValues(new Uint8Array(16))
    const nextIv = crypto.getRandomValues(new Uint8Array(12))
    const nextKey = await deriveKey(nextPassword, nextSalt)
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nextIv }, nextKey, encoder.encode(JSON.stringify(currentLedger)))
    if (readStorage() !== expected) {
      throw new VaultError('CONCURRENT_MODIFICATION', 'Archivio modificato in un’altra scheda. Blocca e riapri.')
    }
    const serialized = JSON.stringify({ salt: [...nextSalt], iv: [...nextIv], data: [...new Uint8Array(data)] })
    try {
      await writeStorage(expected, serialized)
    } catch (err) {
      throw mapStorageError(err)
    }
    salt = nextSalt
    key = nextKey
    revision = serialized
  }

  if (!stored || isBackup) await save(ledger)
  return { ledger, save, changePassphrase }
}
