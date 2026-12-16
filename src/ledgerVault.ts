import { clearStorage, readStorage, writeStorage } from './vaultStorage.ts'
import type { SavedValuation } from './RevolutValuation'
import type { RevolutSnapshot } from './RevolutInvestments'
import type { Report } from './portfolioReport'
export type Account = { id: string; name: string; provider: string; opening: number }
export type Movement = { id: string; account: string; date: string; label: string; cents: number; kind: 'income' | 'expense' | 'transfer' }
export type SharedExpense = { id: string; label: string; cents: number; payer: 'me' | 'other' }
export type Space = { id: string; name: string; member: string; expenses: SharedExpense[] }
export type Ledger = { accounts: Account[]; movements: Movement[]; spaces: Space[]; portfolio?: Report; revolutInvestments?: RevolutSnapshot; revolutValuation?: SavedValuation }

export type VaultErrorCode =
  | 'wrong-passphrase'
  | 'invalid-json'
  | 'invalid-schema'
  | 'backup-conflict'
  | 'storage-failure'

export class VaultError extends Error {
  readonly code: VaultErrorCode
  constructor(code: VaultErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'VaultError'
    this.code = code
  }
}

type StoredEnvelope = { salt: number[]; iv: number[]; data: number[] }
type UnlockOptions = { replace?: boolean }

const encoder = new TextEncoder()
export const emptyLedger: Ledger = { accounts: [], movements: [], spaces: [] }
export const hasVault = () => readStorage() !== null

export const encryptedBackup = () => readStorage()

function isByteArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.length > 0 && value.every(item => typeof item === 'number' && Number.isInteger(item) && item >= 0 && item <= 255)
}

function parseEnvelope(source: string, fromBackup: boolean): StoredEnvelope {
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
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !isByteArray((parsed as StoredEnvelope).salt) ||
    !isByteArray((parsed as StoredEnvelope).iv) ||
    !isByteArray((parsed as StoredEnvelope).data)
  ) {
    throw new VaultError(
      'invalid-json',
      fromBackup
        ? 'Il file selezionato non è una copia cifrata valida di Orizzonte. Scegli un altro file .json.'
        : 'Il formato cifrato dell’archivio locale è danneggiato. Ripristina una copia cifrata o azzera l’archivio da «Recupero archivio».',
    )
  }
  return parsed as StoredEnvelope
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
    !Array.isArray((parsed as Ledger).spaces)
  ) {
    throw new VaultError(
      'invalid-schema',
      'La struttura dell’archivio non è valida. Seleziona una copia cifrata compatibile con Orizzonte.',
    )
  }
  return parsed as Ledger
}

function toStorageError(cause: unknown, fallback: string): VaultError {
  if (cause instanceof VaultError) return cause
  if (cause instanceof Error && cause.message.startsWith('Archivio modificato')) {
    return new VaultError('storage-failure', cause.message, { cause })
  }
  return new VaultError('storage-failure', fallback, { cause })
}

export async function resetVault() {
  let raw: string | null
  try {
    raw = readStorage()
  } catch (cause) {
    throw toStorageError(cause, 'Impossibile accedere allo spazio locale del dispositivo. Ricarica la pagina e riprova.')
  }
  try {
    await clearStorage(raw)
  } catch (cause) {
    throw toStorageError(cause, 'Impossibile azzerare l’archivio locale. Verifica i permessi di archiviazione e riprova.')
  }
}

export async function unlockVault(password: string, backup?: string, options?: UnlockOptions) {
  let raw: string | null
  try {
    raw = readStorage()
  } catch (cause) {
    throw toStorageError(cause, 'Impossibile leggere lo spazio locale del dispositivo. Ricarica la pagina e riprova.')
  }
  const fromBackup = backup !== undefined
  if (fromBackup && raw !== null && !options?.replace) {
    throw new VaultError(
      'backup-conflict',
      'Esiste già un archivio locale. Apri «Recupero archivio» e conferma la sostituzione per ripristinare questa copia.',
    )
  }
  const source = fromBackup ? backup : raw
  const stored = source !== null ? parseEnvelope(source, fromBackup) : undefined
  const salt = stored ? Uint8Array.from(stored.salt) : crypto.getRandomValues(new Uint8Array(16))
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600_000, hash: 'SHA-256' },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  )
  let ledger: Ledger
  if (stored) {
    let decrypted: ArrayBuffer
    try {
      decrypted = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: Uint8Array.from(stored.iv) }, key, Uint8Array.from(stored.data),
      )
    } catch (cause) {
      throw new VaultError(
        'wrong-passphrase',
        fromBackup
          ? 'Passphrase errata per questa copia cifrata. Verifica la passphrase e riprova.'
          : 'Passphrase errata. Controlla eventuali maiuscole o usa «Recupero archivio» per ripristinare una copia o azzerare i dati locali.',
        { cause },
      )
    }
    ledger = parseLedger(new TextDecoder().decode(decrypted))
  } else {
    ledger = emptyLedger
  }
  let revision = raw
  let currentLedger = ledger
  async function save(next: Ledger, previous: Ledger = currentLedger) {
    if (previous !== currentLedger) throw new VaultError('storage-failure', 'Archivio aggiornato durante l’operazione. Riprova.')
    const expected = revision
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(JSON.stringify(next)))
    let currentStored: string | null
    try {
      currentStored = readStorage()
    } catch (cause) {
      throw toStorageError(cause, 'Impossibile accedere allo spazio locale del dispositivo. Riprova.')
    }
    if (currentStored !== expected) throw new VaultError('storage-failure', 'Archivio modificato in un’altra scheda. Blocca e riapri.')
    const serialized = JSON.stringify({ salt: [...salt], iv: [...iv], data: [...new Uint8Array(data)] })
    try {
      await writeStorage(expected, serialized)
    } catch (cause) {
      throw toStorageError(cause, 'Impossibile salvare l’archivio nello spazio locale. Verifica lo spazio disponibile o le impostazioni di privacy del browser e riprova.')
    }
    revision = serialized
    currentLedger = next
  }
  if (!stored || fromBackup) await save(ledger)
  return { ledger, save }
}
